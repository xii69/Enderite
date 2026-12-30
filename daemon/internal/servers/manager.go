package servers

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/xii69/enderite/daemon/internal/docker"
	"github.com/xii69/enderite/daemon/internal/fswalk"
	"github.com/xii69/enderite/daemon/internal/quota"
)

var (
	ErrNotFound     = errors.New("server container does not exist")
	ErrConflict     = errors.New("conflict")
	ErrImageMissing = errors.New("image is not present on the node; run an install first")
	ErrDiskFull     = errors.New("server data exceeds its disk limit")
	// ErrDiskDetached: the server has a disk image that is not mounted on its folder (see quota.Detached).
	ErrDiskDetached = fmt.Errorf("%w: this server's disk is not mounted, so its folder does not show its files. "+
		"Start the server (that mounts its disk) or restart the daemon on its node; if that fails, the daemon's log says why", ErrConflict)
)

type Manager struct {
	Root   string // dataRoot
	NodeID string
	User   string // uid:gid containers run as
	Docker *docker.Client
	// Quota, when set, gives each server a hard disk limit (see package quota). Nil = soft limit only.
	Quota quota.Quotaer

	mu    sync.Mutex
	locks map[string]*sync.Mutex
	disk  map[string]diskSample
	// measuring: servers whose disk use is being measured in the background.
	measuring map[string]bool
	peaks     map[string]peakSample
	// recs: console recorders that are following a container's output into the archive (see consolelog.go).
	recs map[string]*recorders
	// ready: per server, the run (container StartedAt) in which the "ready" line was seen (see ready.go).
	ready map[string]readyMark
	// trims: per server, a pending "give freed space back" request after files were deleted (see trimSoon).
	trims map[string]*time.Timer
	// writes: per server folder, held from the last check of a file until its replacement is in place (see writeAtomicThen).
	writes map[string]*sync.Mutex
	// searches limits how many text searches run at once on the node.
	searches chan struct{}

	// CopyMaxBytes and CopiesMaxBytes cap the copies kept before files are replaced (see filecopies.go), and LogScanBytes how much
	// of a log file is read (see logfiles.go). 0: the defaults; tests lower them.
	CopyMaxBytes, CopiesMaxBytes, LogScanBytes int64

	// SuperviseEvery and QuotaEvery tune Supervise (defaults 3 s and 20 s); tests shorten them.
	SuperviseEvery, QuotaEvery time.Duration
}

type diskSample struct {
	at    time.Time
	bytes int64
}

func NewManager(root, nodeID, user string, d *docker.Client) *Manager {
	return &Manager{Root: root, NodeID: nodeID, User: user, Docker: d, locks: map[string]*sync.Mutex{}, disk: map[string]diskSample{}, measuring: map[string]bool{}, peaks: map[string]peakSample{}, recs: map[string]*recorders{}, ready: map[string]readyMark{}, writes: map[string]*sync.Mutex{}, searches: make(chan struct{}, concurrentSearches)}
}

// Lock serialises operations on one server (container changes, restores). The returned func releases it.
func (m *Manager) Lock(id string) func() { return m.lock(id) }

func (m *Manager) Dir(id string) string { return filepath.Join(m.Root, "servers", id) }

// CheckDisk refuses work on a server folder whose disk image is not mounted (ErrDiskDetached): reading it would show an
// empty server, a backup of it would be empty (and could push good backups out through retention), and writing into it
// would leave loose files next to the image.
func (m *Manager) CheckDisk(id string) error { return checkDisk(m.Dir(id)) }

func checkDisk(dir string) error {
	if quota.Detached(dir) {
		return ErrDiskDetached
	}
	return nil
}

func (m *Manager) lock(id string) func() {
	m.mu.Lock()
	l, ok := m.locks[id]
	if !ok {
		l = &sync.Mutex{}
		m.locks[id] = l
	}
	m.mu.Unlock()
	l.Lock()
	return l.Unlock
}

// Ensure (re)creates the container for a server from spec. A running server must be stopped first.
func (m *Manager) Ensure(ctx context.Context, id string, s *Spec) (string, error) {
	cid, _, err := m.EnsureInfo(ctx, id, s)
	return cid, err
}

// EnsureInfo is Ensure plus what the daemon did beyond the spec (see EnsureInfo).
func (m *Manager) EnsureInfo(ctx context.Context, id string, s *Spec) (string, EnsureResult, error) {
	var res EnsureResult
	cid, err := m.ensure(ctx, id, s, &res)
	return cid, res, err
}

func (m *Manager) ensure(ctx context.Context, id string, spec *Spec, res *EnsureResult) (string, error) {
	s := spec
	if !ValidID(id) {
		return "", fmt.Errorf("invalid server id")
	}
	if err := s.Validate(); err != nil {
		return "", err
	}
	defer m.lock(id)()
	dir := m.Dir(id)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	ChownTree(dir, m.User)
	// A server with fonts runs on the image built from its base image, so while that one is on the node the base
	// image itself is not needed (and is not downloaded again, which may not be possible from here).
	if !(s.Fonts && m.hasImage(ctx, fontsTag(s.Image))) {
		if err := m.ensureImage(ctx, s.Image); err != nil {
			return "", err
		}
	}
	if s.JavaRuntime != "" && !m.JavaInstalled(s.JavaRuntime) {
		return "", fmt.Errorf("%w: the selected Java runtime is not installed on this node", ErrConflict)
	}
	if s.Fonts {
		eff := *s
		if img, err := m.fontsImage(ctx, s.Image); err != nil {
			res.Warning = "fonts could not be added to the Java image: " + err.Error()
		} else {
			eff.Image = img
			res.Fonts = true
		}
		s = &eff // the hash and the container use the image that is really run
	}
	name := ContainerName(id)
	if ins, err := m.Docker.Inspect(ctx, name); err == nil {
		if ins.Config.Labels["enderite.spec_hash"] == s.Hash(dir, m.User) {
			return ins.ID, nil // already exactly as requested
		}
		if ins.State.Running {
			return "", fmt.Errorf("%w: stop the server before changing its configuration", ErrConflict)
		}
		if err := m.Docker.Remove(ctx, name, true); err != nil {
			return "", err
		}
	} else if !errors.Is(err, docker.ErrNotFound) {
		return "", err
	}
	// Docker accepts attaching a not-yet-started container to a network that does not exist and only fails at start,
	// so verify every network first (it must exist and be managed by Enderite).
	for _, n := range s.Networks {
		if _, err := m.Docker.InspectNetwork(ctx, NetworkName(n.ID)); err != nil {
			if errors.Is(err, docker.ErrNotFound) {
				return "", fmt.Errorf("network %s does not exist on this node", n.ID)
			}
			return "", err
		}
	}
	if m.Quota != nil {
		if err := m.Quota.Ensure(ctx, id, s.DiskMB); err != nil {
			return "", quotaErr(err)
		}
		ChownTree(dir, m.User)
	}
	cid, err := m.Docker.Create(ctx, name, ContainerConfig(id, m.NodeID, dir, m.JavaDir(s.JavaRuntime), m.User, s))
	if err != nil {
		return "", err
	}
	for _, n := range s.Networks {
		if err := m.Docker.ConnectNetwork(ctx, NetworkName(n.ID), cid, n.Aliases); err != nil {
			_ = m.Docker.Remove(ctx, name, true) // never leave a half-attached container behind
			if errors.Is(err, docker.ErrNotFound) {
				return "", fmt.Errorf("network %s does not exist on this node", n.ID)
			}
			return "", fmt.Errorf("attaching network %s: %w", n.ID, err)
		}
	}
	return cid, nil
}

func (m *Manager) Power(ctx context.Context, id, action string) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	defer m.lock(id)()
	name := ContainerName(id)
	ins, err := m.Docker.Inspect(ctx, name)
	if errors.Is(err, docker.ErrNotFound) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	timeout := 30
	if v, err := strconv.Atoi(ins.Config.Labels["enderite.stop_timeout"]); err == nil {
		timeout = v
	}
	start := func() error {
		if ins.State.Running {
			return fmt.Errorf("%w: already running", ErrConflict)
		}
		if mb, err := strconv.ParseInt(ins.Config.Labels["enderite.disk_mb"], 10, 64); err == nil && m.Quota != nil {
			// the filesystem is not mounted after a reboot: mount it (idempotent) before the container binds the directory
			if err := m.Quota.Ensure(ctx, id, mb); err != nil {
				return quotaErr(err)
			}
		}
		if mb, err := strconv.ParseInt(ins.Config.Labels["enderite.disk_mb"], 10, 64); err == nil {
			if used := m.diskUsage(id, true); used > mb*1024*1024 {
				return fmt.Errorf("%w: using %d MiB of %d MiB", ErrDiskFull, used>>20, mb)
			}
		}
		if err := m.Docker.Start(ctx, name); err != nil {
			return err
		}
		// Archive the output from the very first line: a server that crashes within a second of starting must still leave its log
		// behind, and the 3 s supervision poll would not have seen it running yet.
		if after, err := m.Docker.Inspect(ctx, name); err == nil {
			m.startRecording(context.Background(), id, after.State.StartedAt)
		}
		return nil
	}
	switch action {
	case "start":
		return start()
	case "stop":
		if !ins.State.Running {
			return nil
		}
		return m.Docker.Stop(ctx, name, timeout)
	case "kill":
		if !ins.State.Running {
			return nil
		}
		return m.Docker.Kill(ctx, name)
	case "restart":
		if ins.State.Running {
			if err := m.Docker.Stop(ctx, name, timeout); err != nil {
				return err
			}
			ins.State.Running = false
		}
		return start()
	}
	return fmt.Errorf("unknown power action %q", action)
}

type Status struct {
	Exists        bool   `json:"exists"`
	Status        string `json:"status"` // created | running | exited | …
	Running       bool   `json:"running"`
	Ready         bool   `json:"ready"` // the server printed its "Done" line since this start
	ExitCode      int    `json:"exitCode"`
	OOMKilled     bool   `json:"oomKilled"`
	StartedAt     string `json:"startedAt,omitempty"`
	FinishedAt    string `json:"finishedAt,omitempty"`
	DiskUsedBytes int64  `json:"diskUsedBytes"`
	// DiskExceeded is true while the data directory is over the server's disk limit (the daemon stops such a server and refuses to start it).
	DiskExceeded bool `json:"diskExceeded"`
	// DiskHard is true when the limit is enforced by the filesystem (writes fail at the limit) rather than only checked.
	DiskHard bool `json:"diskHard"`
	// DiskDetached is true when the server has a disk image that is not mounted: its folder looks empty, and file access
	// and backups are refused until it is mounted again (protocol 25).
	DiskDetached bool          `json:"diskDetached,omitempty"`
	Stats        *docker.Stats `json:"stats,omitempty"`
}

func (m *Manager) Status(ctx context.Context, id string, withStats bool) (*Status, error) {
	if !ValidID(id) {
		return nil, fmt.Errorf("invalid server id")
	}
	st := &Status{DiskUsedBytes: m.diskUsage(id, false), DiskHard: m.Quota != nil && quota.Mounted(m.Dir(id)), DiskDetached: quota.Detached(m.Dir(id))}
	ins, err := m.Docker.Inspect(ctx, ContainerName(id))
	if errors.Is(err, docker.ErrNotFound) {
		st.Status = "absent"
		return st, nil
	} else if err != nil {
		return nil, err
	}
	st.Exists, st.Status, st.Running = true, ins.State.Status, ins.State.Running
	if mb, err := strconv.ParseInt(ins.Config.Labels["enderite.disk_mb"], 10, 64); err == nil {
		st.DiskExceeded = quotaExceeded(st.DiskUsedBytes, mb)
	}
	st.ExitCode, st.OOMKilled, st.StartedAt, st.FinishedAt = ins.State.ExitCode, ins.State.OOMKilled, ins.State.StartedAt, ins.State.FinishedAt
	if st.Running {
		st.Ready = m.isReady(ctx, id, ins.State.StartedAt, ins.Config.Labels["enderite.ready_pattern"])
		if withStats {
			if s, err := m.Docker.StatsOnce(ctx, ContainerName(id)); err == nil {
				s.PeakBytes = m.recordPeak(id, st.StartedAt, s.MemoryBytes)
				st.Stats = s
			}
		}
	}
	return st, nil
}

type peakSample struct {
	started string
	bytes   uint64
}

// recordPeak remembers the highest working set seen for this run of the container (a new start resets it) and returns it.
func (m *Manager) recordPeak(id, started string, bytes uint64) uint64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.peaks[id]
	if p.started != started {
		p = peakSample{started: started}
	}
	if bytes > p.bytes {
		p.bytes = bytes
	}
	m.peaks[id] = p
	return p.bytes
}

func (m *Manager) Delete(ctx context.Context, id string, purge bool) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	defer m.lock(id)()
	if err := m.Docker.Remove(ctx, ContainerName(id), true); err != nil && !errors.Is(err, docker.ErrNotFound) {
		return err
	}
	if purge {
		dir := m.Dir(id)
		// Defence in depth: never delete anything that is not exactly <root>/servers/<uuid>.
		if filepath.Dir(dir) != filepath.Join(m.Root, "servers") || filepath.Base(dir) != id {
			return fmt.Errorf("refusing to delete %q", dir)
		}
		m.removeArchive(id)
		_ = os.RemoveAll(m.copiesDir(id))
		if m.Quota != nil {
			if err := m.Quota.Destroy(ctx, id); err != nil {
				return quotaErr(err)
			}
		}
		return os.RemoveAll(dir)
	}
	return nil
}

// diskUsage is the size of the files in the data directory. A measurement is good for 15 s. An older one is still returned
// at once (up to five minutes) while a new one is taken in the background, so a status call never waits for a big folder;
// fresh measures now.
func (m *Manager) diskUsage(id string, fresh bool) int64 {
	if !fresh {
		m.mu.Lock()
		s, ok := m.disk[id]
		age := time.Since(s.at)
		if ok && age < diskStaleFor {
			if age >= diskFreshFor && !m.measuring[id] {
				m.measuring[id] = true
				go func() {
					m.measureDisk(id)
					m.mu.Lock()
					delete(m.measuring, id)
					m.mu.Unlock()
				}()
			}
			m.mu.Unlock()
			return s.bytes
		}
		m.mu.Unlock()
	}
	return m.measureDisk(id)
}

const (
	diskFreshFor = 15 * time.Second
	diskStaleFor = 5 * time.Minute
)

func (m *Manager) measureDisk(id string) int64 {
	at := time.Now()
	var total atomic.Int64
	fswalk.Files(os.DirFS(m.Dir(id)), ".", nil, func(d fs.DirEntry) {
		if info, err := d.Info(); err == nil {
			total.Add(info.Size())
		}
	})
	m.mu.Lock()
	if m.disk[id].at.Before(at) { // never replace a newer measurement with an older one
		m.disk[id] = diskSample{at, total.Load()}
	}
	m.mu.Unlock()
	return total.Load()
}

// ChownTree gives dir to "uid:gid" when running as root; otherwise it is a no-op (the daemon already owns the files
// because containers run as the daemon's own user in that case). Entries that already belong to the user are only looked
// at, not written: changing 40,000 files that need no change took most of the time of saving a server's settings.
func ChownTree(dir, user string) {
	if os.Geteuid() != 0 {
		return
	}
	parts := strings.SplitN(user, ":", 2)
	uid, e1 := strconv.Atoi(parts[0])
	gid := uid
	if len(parts) == 2 {
		gid, _ = strconv.Atoi(parts[1])
	}
	if e1 != nil {
		return
	}
	give := func(p string, info fs.FileInfo) {
		if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) == uid && int(st.Gid) == gid {
			return
		}
		_ = os.Lchown(p, uid, gid)
	}
	root, err := os.Lstat(dir)
	if err != nil {
		return
	}
	give(dir, root)
	if !root.IsDir() {
		return
	}
	fswalk.Entries(os.DirFS(dir), ".", nil, func(p string, d fs.DirEntry) bool {
		if info, err := d.Info(); err == nil {
			give(filepath.Join(dir, p), info)
		}
		return true
	})
}

// DefaultContainerUser: the daemon's own uid:gid, or 1000:1000 when the daemon runs as root.
func DefaultContainerUser() string {
	if os.Geteuid() == 0 {
		return "1000:1000"
	}
	return fmt.Sprintf("%d:%d", os.Geteuid(), os.Getegid())
}

// Logs returns the last n log lines of the current container (empty if none).
func (m *Manager) Logs(ctx context.Context, id string, n int) ([]string, error) {
	if !ValidID(id) {
		return nil, fmt.Errorf("invalid server id")
	}
	if n < 1 || n > 1000 {
		n = 100
	}
	ins, ierr := m.Docker.Inspect(ctx, ContainerName(id))
	if ierr != nil || !ins.State.Running {
		// Not running (or gone): the archive is the complete record, docker only has the last container's output. The recorder may
		// still be writing the final lines of the run that just ended.
		m.waitRecording(ctx, id, 3*time.Second)
		if a := m.ArchivedTail(id, n); len(a) > 0 {
			return a, nil
		}
	}
	ls, err := m.Docker.LogsTail(ctx, ContainerName(id), n, 0)
	if errors.Is(err, docker.ErrNotFound) {
		return []string{}, nil
	}
	return ls, err
}

// runStart is when the container's current (or last) run began, in the form Docker's log filters take.
func (m *Manager) runStart(ctx context.Context, id string) (string, error) {
	ins, err := m.Docker.Inspect(ctx, ContainerName(id))
	if err != nil {
		return "", mapDockerErr(err)
	}
	t, perr := time.Parse(time.RFC3339Nano, ins.State.StartedAt)
	if perr != nil || t.Unix() <= 0 {
		return "", ErrNeverStarted
	}
	return fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond()), nil
}

// ErrNeverStarted: the container exists but has not run, so there is no "run" to measure from.
var ErrNeverStarted = errors.New("the server has not run yet")

// ConsoleBeforeRun delivers the last n lines (all when n < 0) printed before the current run began. Docker holds them while the
// container exists; the console archive also survives a recreated container (settings change, reinstall) but has no run markers, so
// there the previous output is the archive without the lines the current run printed. Whichever holds more is used.
func (m *Manager) ConsoleBeforeRun(ctx context.Context, id string, n int, fn func(string)) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	name := ContainerName(id)
	since, err := m.runStart(ctx, id)
	if errors.Is(err, ErrNeverStarted) {
		return nil
	}
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil // no container: nothing ran, nothing to show
		}
		return err
	}
	prev, err := m.Docker.LogsBefore(ctx, name, since, -1)
	if err != nil && !errors.Is(err, docker.ErrNotFound) {
		return mapDockerErr(err)
	}
	if cur, cerr := m.Docker.LogsSince(ctx, name, since); cerr == nil {
		if arch := m.ArchivedTail(id, 1<<30); len(arch) > len(cur) && len(arch)-len(cur) > len(prev) {
			prev = arch[:len(arch)-len(cur)]
		}
	}
	if n >= 0 && len(prev) > n {
		prev = prev[len(prev)-n:]
	}
	for _, l := range prev {
		fn(l)
	}
	return nil
}

// ConsoleRun streams the current run: its last n lines (all when n < 0), then new output until ctx ends or the container stops.
func (m *Manager) ConsoleRun(ctx context.Context, id string, n int, fn func(string)) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	since, err := m.runStart(ctx, id)
	if errors.Is(err, ErrNeverStarted) {
		return nil
	}
	if err != nil {
		return err
	}
	return mapDockerErr(m.Docker.LogsFollow(ctx, ContainerName(id), n, since, fn))
}

// MaxCommandLen bounds a console command; a command is exactly one line (no CR/LF) so one request is one command.
const MaxCommandLen = 1000

// Console streams the container's output line by line until ctx ends or the container stops. tail < 0 = everything;
// fromStart limits output to the current run (since the container's StartedAt).
func (m *Manager) Console(ctx context.Context, id string, tail int, fromStart bool, fn func(string)) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	name := ContainerName(id)
	since := ""
	if !fromStart && tail != 0 {
		if ins, err := m.Docker.Inspect(ctx, name); err != nil || !ins.State.Running {
			m.waitRecording(ctx, id, 3*time.Second)
			n := tail
			if n < 0 || n > 2000 {
				n = 2000
			}
			if a := m.ArchivedTail(id, n); len(a) > 0 {
				for _, l := range a {
					fn(l)
				}
				return nil
			}
		}
	}
	if fromStart {
		ins, err := m.Docker.Inspect(ctx, name)
		if err != nil {
			return mapDockerErr(err)
		}
		if t, err := time.Parse(time.RFC3339Nano, ins.State.StartedAt); err == nil && t.Unix() > 0 {
			since = fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond())
			tail = -1
		}
	}
	return mapDockerErr(m.Docker.LogsFollow(ctx, name, tail, since, fn))
}

// Command sends one line to the running server's stdin (what typing into the Minecraft console does).
func (m *Manager) Command(ctx context.Context, id, cmd string) error {
	if !ValidID(id) {
		return fmt.Errorf("invalid server id")
	}
	if strings.TrimSpace(cmd) == "" || len(cmd) > MaxCommandLen || strings.ContainsAny(cmd, "\r\n\x00") {
		return fmt.Errorf("a command must be a single non-empty line of at most %d characters", MaxCommandLen)
	}
	name := ContainerName(id)
	ins, err := m.Docker.Inspect(ctx, name)
	if err != nil {
		return mapDockerErr(err)
	}
	if !ins.State.Running {
		return fmt.Errorf("%w: the server is not running", ErrConflict)
	}
	return mapDockerErr(m.Docker.SendStdin(ctx, name, cmd))
}

// MaxCommandWait bounds how long CommandOutput listens.
const (
	MaxCommandWait  = 10 * time.Second
	maxCommandLines = 1000
)

// CommandOutput sends a command and returns what the server prints in the time after it. The console does not say which line
// answers which command, so other output of that moment is included and a slow answer is missed. more: there were too many lines.
func (m *Manager) CommandOutput(ctx context.Context, id, cmd string, wait time.Duration) (lines []string, more bool, err error) {
	since := time.Now()
	if err := m.Command(ctx, id, cmd); err != nil {
		return nil, false, err
	}
	select {
	case <-time.After(min(wait, MaxCommandWait)):
	case <-ctx.Done():
		return nil, false, ctx.Err()
	}
	lines, err = m.Docker.LogsSince(ctx, ContainerName(id), fmt.Sprintf("%d.%09d", since.Unix(), since.Nanosecond()))
	if err != nil {
		return nil, false, mapDockerErr(err)
	}
	if len(lines) > maxCommandLines {
		return lines[:maxCommandLines], true, nil
	}
	return lines, false, nil
}

func mapDockerErr(err error) error {
	if errors.Is(err, docker.ErrNotFound) {
		return fmt.Errorf("%w: the server has no container yet", ErrNotFound)
	}
	return err
}

// quotaErr maps quota-service failures onto the daemon's error vocabulary (409 for "stop the server first" / "does not fit").
func quotaErr(err error) error {
	var qe *quota.Error
	if errors.As(err, &qe) {
		switch qe.Code {
		case quota.CodeBusy, quota.CodeTooSmall, quota.CodeConflict:
			return fmt.Errorf("%w: %s", ErrConflict, qe.Msg)
		}
	}
	return err
}

// ensureImage makes sure the Java image a server runs on is on the node. Images can disappear without the server
// changing (a manual docker image prune or system prune, Docker reinstalled or switched to another image store), so a
// missing one is pulled again here instead of refusing the start until someone runs an install.
func (m *Manager) ensureImage(ctx context.Context, ref string) error {
	ok, err := m.Docker.ImageExists(ctx, ref)
	if err != nil || ok {
		return err
	}
	pctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	log.Printf("image %s is missing on this node; pulling it again", ref)
	if err := m.Docker.PullImage(pctx, ref, nil); err != nil {
		hint := ""
		if s := err.Error(); pctx.Err() != nil || strings.Contains(s, "timeout") || strings.Contains(s, "dial tcp") || strings.Contains(s, "no such host") || strings.Contains(s, "connection refused") {
			hint = ". This node cannot reach the image registry: set a registry mirror in /etc/docker/daemon.json, or copy the image from another machine with docker save and docker load"
		}
		return fmt.Errorf("%w (downloading %s again failed: %v%s)", ErrImageMissing, ref, err, hint)
	}
	return nil
}

func (m *Manager) hasImage(ctx context.Context, ref string) bool {
	ok, err := m.Docker.ImageExists(ctx, ref)
	return err == nil && ok
}

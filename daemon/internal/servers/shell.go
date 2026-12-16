package servers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/xii69/enderite/daemon/internal/jobs"
)

// Shell runs one command in the server's folder, in a throw-away container made from the server's own image: the same
// unprivileged user, the same read-only root file system with only /data and /tmp writable, every capability dropped,
// no-new-privileges, and the server's memory and CPU limits. Unlike the server it has no published ports; it may use
// the network (the panel's administrator asked for that, and it needs the permission servers.shell).
//
// It works while the server is stopped, which is the point: a Java app has no console that accepts commands, so this is
// how the administrator unpacks an archive, edits a database, or runs the program's own command line tool.

const (
	// MaxShellSeconds is the longest a command may run; the default is 60.
	MaxShellSeconds = 600
	shellLineMax    = 4096
	shellOutputMax  = 1 << 20 // bytes kept in the job log in total, the rest is dropped and said so
)

// ShellRequest is the body of POST /v1/servers/{id}/shell. The image, runtime, limits and environment are the server's
// own, rebuilt by the API from its settings, so the command runs in exactly the world the program runs in.
type ShellRequest struct {
	Image       string            `json:"image"`
	JavaRuntime string            `json:"javaRuntime,omitempty"`
	MemoryMB    int64             `json:"memoryMb"`
	CPUPercent  int64             `json:"cpuPercent"`
	DiskMB      int64             `json:"diskMb"`
	TmpMB       int64             `json:"tmpMb,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
	Command     string            `json:"command"`
	// Workdir is a folder inside the server folder, relative ("" = the folder itself).
	Workdir    string `json:"workdir,omitempty"`
	TimeoutSec int    `json:"timeoutSec,omitempty"`
}

var shellSegRe = regexp.MustCompile(`^[A-Za-z0-9._ +@=,-]{1,200}$`)

// Validate checks everything that comes from the request. The command itself is not restricted: it runs unprivileged in the
// sandbox described above, and the call is audited by the API.
func (r *ShellRequest) Validate() error {
	if strings.TrimSpace(r.Command) == "" {
		return errors.New("command is empty")
	}
	if len(r.Command) > 8192 || strings.ContainsRune(r.Command, 0) {
		return errors.New("command is too long or contains a NUL byte")
	}
	if r.TimeoutSec < 0 || r.TimeoutSec > MaxShellSeconds {
		return fmt.Errorf("timeoutSec must be between 1 and %d", MaxShellSeconds)
	}
	if r.Workdir != "" {
		clean := path.Clean(r.Workdir)
		if clean != r.Workdir || strings.HasPrefix(clean, "/") || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
			return errors.New("workdir must be a relative folder inside the server folder")
		}
		for _, seg := range strings.Split(clean, "/") {
			if seg == ".." || !shellSegRe.MatchString(seg) {
				return fmt.Errorf("workdir segment %q is not allowed", seg)
			}
		}
	}
	return r.spec().Validate()
}

// spec is the server configuration the container is built from. The command line is a placeholder that satisfies the
// validator; RunShell replaces it.
func (r *ShellRequest) spec() *Spec {
	return &Spec{Image: r.Image, Cmd: []string{"java", "-jar", "app.jar"}, Env: r.Env, MemoryMB: r.MemoryMB, CPUPercent: r.CPUPercent, DiskMB: r.DiskMB, TmpMB: r.TmpMB, JavaRuntime: r.JavaRuntime}
}

// ShellResult is the job's Detail when the command ran (whatever its exit code).
type ShellResult struct {
	ExitCode  int  `json:"exitCode"`
	TimedOut  bool `json:"timedOut"`
	Truncated bool `json:"truncated"`
}

var shellRunning sync.Map // server id → struct{}: one command at a time per server

// RunShell executes the request and records the output as the job's log. It returns an error only when the command could
// not be run at all; a command that ran and failed is a successful job whose result carries the exit code.
func (m *Manager) RunShell(ctx context.Context, store *jobs.Store, jobID, id string, req ShellRequest) error {
	if !ValidID(id) {
		return errors.New("invalid server id")
	}
	if err := req.Validate(); err != nil {
		return err
	}
	if _, busy := shellRunning.LoadOrStore(id, struct{}{}); busy {
		return fmt.Errorf("%w: a command is already running for this server", ErrConflict)
	}
	defer shellRunning.Delete(id)
	dir := m.Dir(id)
	if err := checkDisk(dir); err != nil {
		return err
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return errors.New("the server has no folder yet")
	}
	if ok, err := m.Docker.ImageExists(ctx, req.Image); err != nil {
		return err
	} else if !ok {
		return ErrImageMissing
	}
	if req.JavaRuntime != "" && !m.JavaInstalled(req.JavaRuntime) {
		return fmt.Errorf("%w: the selected Java runtime is not installed on this node", ErrConflict)
	}
	work := DataMount
	if req.Workdir != "" {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return err
		}
		st, err := root.Stat(req.Workdir)
		root.Close()
		if err != nil || !st.IsDir() {
			return fmt.Errorf("the folder %q does not exist in the server folder", req.Workdir)
		}
		work = DataMount + "/" + req.Workdir
	}
	if m.Quota != nil {
		if err := m.Quota.Ensure(ctx, id, req.DiskMB); err != nil {
			return quotaErr(err)
		}
	}
	spec := req.spec()
	cfg := ContainerConfig(id, m.NodeID, dir, m.JavaDir(spec.JavaRuntime), m.User, spec)
	cfg["Cmd"] = []string{"sh", "-c", req.Command}
	cfg["WorkingDir"] = work
	cfg["OpenStdin"] = false
	delete(cfg, "ExposedPorts")
	delete(cfg, "StopTimeout")
	cfg["Labels"] = map[string]string{"enderite.managed": "true", "enderite.shell": id, "enderite.node": m.NodeID}
	hc := cfg["HostConfig"].(map[string]any)
	delete(hc, "PortBindings")
	hc["PidsLimit"] = int64(512)
	// The server's networks are not joined: the command sits on Docker's default bridge, so it can reach the internet
	// but not the other containers of the administrator's own networks by name.
	name := "enderite-shell-" + strings.ReplaceAll(jobID, "/", "")
	cid, err := m.Docker.Create(ctx, name, cfg)
	if err != nil {
		return err
	}
	defer m.Docker.Remove(context.Background(), cid, true)
	if err := m.Docker.Start(ctx, cid); err != nil {
		return err
	}
	timeout := time.Duration(req.TimeoutSec) * time.Second
	if timeout == 0 {
		timeout = 60 * time.Second
	}
	var (
		mu        sync.Mutex
		total     int
		truncated bool
	)
	followDone := make(chan struct{})
	go func() {
		defer close(followDone)
		_ = m.Docker.LogsFollow(context.Background(), cid, -1, "", func(line string) {
			mu.Lock()
			defer mu.Unlock()
			if len(line) > shellLineMax {
				line = line[:shellLineMax] + " …(line cut)"
			}
			if total+len(line) > shellOutputMax {
				truncated = true
				return
			}
			total += len(line) + 1
			store.Logf(jobID, line)
		})
	}()
	wctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	code, werr := m.Docker.Wait(wctx, cid)
	res := ShellResult{ExitCode: code}
	if werr != nil {
		if wctx.Err() == nil {
			return werr
		}
		res.TimedOut = true
		res.ExitCode = -1
		_ = m.Docker.Remove(context.Background(), cid, true) // kills it; the log stream ends with the container
	}
	select {
	case <-followDone:
	case <-time.After(5 * time.Second):
	}
	mu.Lock()
	res.Truncated = truncated
	mu.Unlock()
	b, _ := json.Marshal(res)
	store.Update(jobID, func(j *jobs.Job) { j.Detail = string(b) })
	return nil
}

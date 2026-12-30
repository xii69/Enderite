package servers

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/xii69/enderite/daemon/internal/docker"
)

// The console archive keeps what a server printed even after its container is recreated (reinstall, version change,
// removal), so the panel can still show history. It lives outside the server's data directory: it does not count
// towards the disk quota and a plugin or player cannot touch it.
const (
	archiveMaxBytes = 4 << 20 // per file; the active file plus archiveKeep older ones are retained
	archiveKeep     = 2
	maxArchivedLine = 8192
)

func (m *Manager) archivePath(id string) string { return filepath.Join(m.Root, "console", id+".log") }

var lineBreaks = strings.NewReplacer("\r", "", "\n", " ")

// archive appends lines to the server's console archive, rotating when the file is full.
func (m *Manager) archive(id string, lines ...string) {
	if len(lines) == 0 || !ValidID(id) {
		return
	}
	p := m.archivePath(id)
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return
	}
	if st, err := os.Stat(p); err == nil && st.Size() >= archiveMaxBytes {
		for i := archiveKeep; i >= 1; i-- {
			from := p
			if i > 1 {
				from = fmt.Sprintf("%s.%d", p, i-1)
			}
			_ = os.Rename(from, fmt.Sprintf("%s.%d", p, i))
		}
	}
	f, err := os.OpenFile(p, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o640)
	if err != nil {
		return
	}
	defer f.Close()
	var b bytes.Buffer
	for _, l := range lines {
		if len(l) > maxArchivedLine {
			l = l[:maxArchivedLine] + "…"
		}
		if strings.ContainsAny(l, "\r\n") {
			l = lineBreaks.Replace(l)
		}
		b.WriteString(l)
		b.WriteByte('\n')
	}
	_, _ = f.Write(b.Bytes())
}

// ArchivedTail returns the last n archived lines (oldest first), reading older rotations when needed.
func (m *Manager) ArchivedTail(id string, n int) []string {
	if !ValidID(id) || n < 1 {
		return nil
	}
	p := m.archivePath(id)
	var out []string
	files := []string{p}
	for i := 1; i <= archiveKeep; i++ {
		files = append(files, fmt.Sprintf("%s.%d", p, i))
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		ls := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
		if len(ls) == 1 && ls[0] == "" {
			continue
		}
		out = append(ls, out...)
		if len(out) >= n {
			break
		}
	}
	if len(out) > n {
		out = out[len(out)-n:]
	}
	return out
}

func (m *Manager) removeArchive(id string) {
	p := m.archivePath(id)
	_ = os.Remove(p)
	for i := 1; i <= archiveKeep; i++ {
		_ = os.Remove(fmt.Sprintf("%s.%d", p, i))
	}
}

// quotaExceeded reports whether usage is over the limit (a limit of zero or less means "no limit").
func quotaExceeded(usedBytes, limitMB int64) bool {
	return limitMB > 0 && usedBytes > limitMB*1024*1024
}

// Supervise runs until ctx ends. Every few seconds it (1) starts a recorder for each running server so its output is
// archived, and (2) stops any running server whose data directory has grown past its disk limit.
func (m *Manager) Supervise(ctx context.Context) {
	lastQuota := map[string]time.Time{}
	every, quotaEvery := m.SuperviseEvery, m.QuotaEvery
	if every <= 0 {
		every = 3 * time.Second
	}
	if quotaEvery <= 0 {
		quotaEvery = 20 * time.Second
	}
	t := time.NewTicker(every)
	defer t.Stop()
	var swept time.Time
	for {
		if time.Since(swept) > copiesSweepEvery {
			swept = time.Now()
			m.sweepCopies()
		}
		ids := m.serverIDs()
		for _, id := range ids {
			ins, err := m.Docker.Inspect(ctx, ContainerName(id))
			if err != nil || !ins.State.Running {
				continue
			}
			m.startRecording(ctx, id, ins.State.StartedAt)
			if mb, err := strconv.ParseInt(ins.Config.Labels["enderite.disk_mb"], 10, 64); err == nil && time.Since(lastQuota[id]) > quotaEvery {
				lastQuota[id] = time.Now()
				if used := m.diskUsage(id, true); quotaExceeded(used, mb) {
					m.archive(id, fmt.Sprintf("[Enderite] Disk limit exceeded (%d MiB used of %d MiB). Stopping the server to protect the node; free up space and start it again.", used>>20, mb))
					go func(id string) {
						sctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
						defer cancel()
						_ = m.Power(sctx, id, "stop")
					}(id)
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) serverIDs() []string {
	ents, err := os.ReadDir(filepath.Join(m.Root, "servers"))
	if err != nil {
		return nil
	}
	var ids []string
	for _, e := range ents {
		if e.IsDir() && ValidID(e.Name()) {
			ids = append(ids, e.Name())
		}
	}
	return ids
}

// recorders are the console recorders of one server that have not finished yet, keyed by the container start they follow.
type recorders struct {
	started map[string]bool
	done    []chan struct{}
}

// startRecording follows the output of the run that began at startedAt into the archive, unless a recorder for that run is
// already working. It returns at once; the recorder ends when the container stops.
func (m *Manager) startRecording(ctx context.Context, id, startedAt string) {
	m.mu.Lock()
	r := m.recs[id]
	if r == nil {
		r = &recorders{started: map[string]bool{}}
		m.recs[id] = r
	}
	if r.started[startedAt] {
		m.mu.Unlock()
		return
	}
	r.started[startedAt] = true
	ch := make(chan struct{})
	r.done = append(r.done, ch)
	m.mu.Unlock()
	go func() {
		m.record(ctx, id, startedAt)
		m.mu.Lock()
		delete(r.started, startedAt)
		for i, c := range r.done {
			if c == ch {
				r.done = append(r.done[:i], r.done[i+1:]...)
				break
			}
		}
		m.mu.Unlock()
		close(ch)
	}()
}

// waitRecording waits (at most max) for the recorders of a server to finish writing, so a read that follows the end of a run
// sees its last lines.
func (m *Manager) waitRecording(ctx context.Context, id string, max time.Duration) {
	m.mu.Lock()
	var pending []chan struct{}
	if r := m.recs[id]; r != nil {
		pending = append(pending, r.done...)
	}
	m.mu.Unlock()
	if len(pending) == 0 {
		return
	}
	timer := time.NewTimer(max)
	defer timer.Stop()
	for _, ch := range pending {
		select {
		case <-ch:
		case <-timer.C:
			return
		case <-ctx.Done():
			return
		}
	}
}

// record follows the container's output into the archive until it stops. After a daemon restart it resumes from the
// archive's last write (at most a second of lines can repeat).
func (m *Manager) record(ctx context.Context, id, startedAt string) {
	since := ""
	if t, err := time.Parse(time.RFC3339Nano, startedAt); err == nil {
		since = fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond())
	}
	if st, err := os.Stat(m.archivePath(id)); err == nil {
		if t, e := time.Parse(time.RFC3339Nano, startedAt); e != nil || st.ModTime().After(t) {
			since = strconv.FormatInt(st.ModTime().Unix(), 10)
		}
	}
	match := func(string) bool { return false }
	done := false
	if ins, err := m.Docker.Inspect(ctx, ContainerName(id)); err == nil {
		if f, err := readyMatcher(ins.Config.Labels["enderite.ready_pattern"]); err == nil {
			match = f
		}
	}
	// Lines that arrive together are written together: one write per line cost several system calls each while a server was
	// starting up and printing thousands of them.
	var batch []string
	write := func() {
		if len(batch) > 0 {
			m.archive(id, batch...)
			batch = batch[:0]
		}
	}
	follow := docker.WithStreamHooks(ctx, docker.StreamHooks{Idle: write})
	_ = m.Docker.LogsFollow(follow, ContainerName(id), -1, since, func(l string) {
		if batch = append(batch, l); len(batch) >= 500 {
			write()
		}
		if !done && match(l) {
			done = true
			m.markReady(id, startedAt)
		}
	})
	write()
}

package servers

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// A Minecraft server is "ready" once it has printed its Done line. The daemon remembers that for the run it saw it in, so the
// answer no longer depends on the line still being among the last lines of the log: a server with many worlds or chatty plugins
// prints thousands of lines after it.
const (
	defaultReadyText = "Done ("
	maxReadyPattern  = 200
	// A run that has not been ready is rescanned from its first line at most this often.
	readyRescanEvery = 5 * time.Second
)

type readyMark struct {
	started string    // container StartedAt of the run
	ok      bool      // the ready line was seen in that run
	scanned time.Time // last full scan of that run's log
}

// readyMatcher compiles the server's ready pattern; empty means the default text.
func readyMatcher(pattern string) (func(string) bool, error) {
	if pattern == "" {
		return func(l string) bool { return strings.Contains(l, defaultReadyText) }, nil
	}
	if len(pattern) > maxReadyPattern {
		return nil, fmt.Errorf("readyPattern is longer than %d characters", maxReadyPattern)
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, fmt.Errorf("readyPattern is not a valid regular expression: %v", err)
	}
	return re.MatchString, nil
}

// markReady records that the run that began at startedAt printed its ready line.
func (m *Manager) markReady(id, startedAt string) {
	m.mu.Lock()
	m.ready[id] = readyMark{started: startedAt, ok: true}
	m.mu.Unlock()
}

// isReady reports whether the run that began at startedAt has printed its ready line. The console recorder marks it the moment
// it sees the line; when that has not happened (the daemon was restarted during the run, or no recorder has caught up yet) the
// whole log of the run is searched, not only its tail.
func (m *Manager) isReady(ctx context.Context, id, startedAt, pattern string) bool {
	m.mu.Lock()
	mk := m.ready[id]
	if mk.started == startedAt && mk.ok {
		m.mu.Unlock()
		return true
	}
	if mk.started == startedAt && time.Since(mk.scanned) < readyRescanEvery {
		m.mu.Unlock()
		return false
	}
	m.ready[id] = readyMark{started: startedAt, scanned: time.Now()}
	m.mu.Unlock()
	match, err := readyMatcher(pattern)
	if err != nil {
		return false
	}
	// To the nanosecond: a restart within the same second must not see the previous run's lines.
	since := "0"
	if t, err := time.Parse(time.RFC3339Nano, startedAt); err == nil {
		since = fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond())
	}
	lines, err := m.Docker.LogsSince(ctx, ContainerName(id), since)
	if err != nil {
		return false
	}
	for _, l := range lines {
		if match(l) {
			m.markReady(id, startedAt)
			return true
		}
	}
	return false
}

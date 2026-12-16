// Package jobs tracks long-running daemon operations (installs, downloads) so the panel can poll progress.
package jobs

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"
)

const (
	Running   = "running"
	Succeeded = "succeeded"
	Failed    = "failed"
	maxLog    = 500
)

type Job struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	ServerID   string     `json:"serverId"`
	Status     string     `json:"status"`
	Progress   int        `json:"progress"`
	Log        []string   `json:"log"`
	Error      string     `json:"error,omitempty"`
	SHA256     string     `json:"sha256,omitempty"`
	Size       int64      `json:"size,omitempty"`
	Verified   bool       `json:"verified"`
	Detail     string     `json:"detail,omitempty"` // job-specific JSON result (e.g. an installed Java runtime)
	StartedAt  time.Time  `json:"startedAt"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
}

type Store struct {
	mu   sync.Mutex
	jobs map[string]*Job
}

func NewStore() *Store { return &Store{jobs: map[string]*Job{}} }

func (s *Store) Create(kind, serverID string) *Job {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	j := &Job{ID: hex.EncodeToString(b), Kind: kind, ServerID: serverID, Status: Running, Log: []string{}, StartedAt: time.Now()}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, o := range s.jobs { // drop finished jobs older than 2h
		if o.FinishedAt != nil && time.Since(*o.FinishedAt) > 2*time.Hour {
			delete(s.jobs, id)
		}
	}
	s.jobs[j.ID] = j
	return j
}

// Running returns the active job of a kind for a server, if any (prevents concurrent installs).
func (s *Store) ActiveFor(serverID string) *Job {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, j := range s.jobs {
		if j.ServerID == serverID && j.Status == Running {
			c := *j
			return &c
		}
	}
	return nil
}

func (s *Store) Update(id string, f func(*Job)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j, ok := s.jobs[id]; ok {
		f(j)
		if len(j.Log) > maxLog {
			j.Log = j.Log[len(j.Log)-maxLog:]
		}
	}
}

func (s *Store) Logf(id, line string) { s.Update(id, func(j *Job) { j.Log = append(j.Log, line) }) }

func (s *Store) Finish(id string, err error) {
	s.Update(id, func(j *Job) {
		now := time.Now()
		j.FinishedAt = &now
		if err != nil {
			j.Status, j.Error = Failed, err.Error()
			j.Log = append(j.Log, "ERROR: "+err.Error())
		} else {
			j.Status, j.Progress = Succeeded, 100
		}
	})
}

// Get returns a copy.
func (s *Store) Get(id string) (Job, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	j, ok := s.jobs[id]
	if !ok {
		return Job{}, false
	}
	c := *j
	c.Log = append([]string{}, j.Log...) // never nil: an empty log must serialise as [] not null
	return c, true
}

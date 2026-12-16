package storage

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Item is the disk use of one thing Enderite keeps for one server or service.
type Item struct {
	ID         string `json:"id"`
	Bytes      int64  `json:"bytes"`
	Files      int64  `json:"files"`
	Count      int    `json:"count,omitempty"`      // backups: number of archives
	Mounted    bool   `json:"mounted,omitempty"`    // a server folder that is its own size-limited filesystem
	ImageBytes int64  `json:"imageBytes,omitempty"` // for a Mounted folder: what its image file occupies on the real disk
	Unreadable int    `json:"unreadable,omitempty"`
}

// DataRoot is Enderite's own data directory, split by purpose.
type DataRoot struct {
	Path     string `json:"path"`
	Servers  []Item `json:"servers"`
	Backups  []Item `json:"backups"`
	Services []Item `json:"services"` // managed MariaDB / Redis containers' data
	Java     []Item `json:"java"`     // installed Java runtimes
	Console  Item   `json:"console"`  // archived console output
	Import   *Node  `json:"import"`   // the import inbox
	Quota    Item   `json:"quota"`    // images of the hard disk limits (counted once, with the servers they belong to)
	Other    Item   `json:"other"`
	Physical int64  `json:"physical"` // what the whole directory occupies on the real disk
}

// Result is one finished (or cut short) scan.
type Result struct {
	StartedAt  time.Time `json:"startedAt"`
	FinishedAt time.Time `json:"finishedAt"`
	DataRoot   *DataRoot `json:"dataRoot"`
	Host       *Node     `json:"host,omitempty"` // "/" down to two levels, when the host scan was asked for
	Partial    bool      `json:"partial"`
}

// State is what the panel polls while a scan runs.
type State struct {
	Status     string     `json:"status"` // idle | running | done | failed
	Phase      string     `json:"phase,omitempty"`
	Seen       int64      `json:"seen"`
	StartedAt  *time.Time `json:"startedAt,omitempty"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
	Error      string     `json:"error,omitempty"`
	Result     *Result    `json:"result,omitempty"`
}

const (
	scanTimeout  = 20 * time.Minute
	scanMaxFiles = 40_000_000
	keepChildren = 40
)

// Scanner runs one scan at a time and remembers the last result (in memory only).
type Scanner struct {
	Root string
	// HostRoot is where the machine-wide look starts ("" means "/"; tests use a temporary folder).
	HostRoot string

	mu     sync.Mutex
	state  State
	walker *Walker
}

func NewScanner(root string) *Scanner { return &Scanner{Root: root, state: State{Status: "idle"}} }

// Snapshot returns the current state; Seen is live while a scan runs.
func (s *Scanner) Snapshot() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.state
	if st.Status == "running" && s.walker != nil {
		st.Seen = s.walker.Seen()
	}
	return st
}

// Start begins a scan in the background. It returns false when one is already running.
func (s *Scanner) Start(host bool) bool {
	s.mu.Lock()
	if s.state.Status == "running" {
		s.mu.Unlock()
		return false
	}
	now := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), scanTimeout)
	s.walker = NewWalker(ctx, scanMaxFiles, keepChildren)
	prev := s.state.Result
	s.state = State{Status: "running", Phase: "Enderite data", StartedAt: &now, Result: prev}
	w := s.walker
	s.mu.Unlock()
	go func() {
		defer cancel()
		res := &Result{StartedAt: now}
		res.DataRoot = s.scanDataRoot(w)
		if host {
			s.setPhase("The rest of the machine")
			hr := s.HostRoot
			if hr == "" {
				hr = "/"
			}
			res.Host = w.Measure(hr, 2)
		}
		res.FinishedAt = time.Now()
		res.Partial = ctx.Err() != nil || w.Seen() > scanMaxFiles
		s.mu.Lock()
		fin := res.FinishedAt
		s.state = State{Status: "done", StartedAt: &now, FinishedAt: &fin, Seen: w.Seen(), Result: res}
		s.walker = nil
		s.mu.Unlock()
	}()
	return true
}

func (s *Scanner) setPhase(p string) {
	s.mu.Lock()
	s.state.Phase = p
	s.mu.Unlock()
}

func dirNames(dir string) []string {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	return out
}

func isDir(p string) bool {
	st, err := os.Lstat(p)
	return err == nil && st.IsDir()
}

func (s *Scanner) scanDataRoot(w *Walker) *DataRoot {
	root := s.Root
	d := &DataRoot{Path: root}
	var rootStat syscall.Stat_t
	_ = syscall.Stat(root, &rootStat)

	images := map[string]int64{} // server id -> quota image bytes on the real disk
	qdir := filepath.Join(root, "quota")
	names := dirNames(qdir)
	if names == nil {
		// The quota service keeps this folder unlistable for the daemon (mode 0711), but an image whose name is known
		// can still be looked up: every server folder has its image at quota/<id>.img (and quota/<id>.img.old during
		// a restore).
		for _, id := range dirNames(filepath.Join(root, "servers")) {
			names = append(names, id+".img", id+".img.old")
		}
	}
	for _, n := range names {
		var st syscall.Stat_t
		if syscall.Lstat(filepath.Join(qdir, n), &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG {
			continue
		}
		b := st.Blocks * 512
		d.Quota.Bytes += b
		d.Quota.Files++
		if id, ok := strings.CutSuffix(n, ".img"); ok {
			images[id] = b
		}
	}
	if isDir(qdir) {
		// The machine-wide look cannot open this folder either: tell it what is inside, so it is not counted as unreadable.
		w.Known(qdir, d.Quota.Bytes, d.Quota.Files)
	}

	s.setPhase("Servers")
	for _, id := range dirNames(filepath.Join(root, "servers")) {
		p := filepath.Join(root, "servers", id)
		if !isDir(p) {
			continue
		}
		n := w.Measure(p, 0)
		it := Item{ID: id, Bytes: n.Bytes, Files: n.Files, Unreadable: n.Unreadable}
		var st syscall.Stat_t
		if syscall.Stat(p, &st) == nil && st.Dev != rootStat.Dev {
			it.Mounted, it.ImageBytes = true, images[id]
			// lost+found on a disk image is root's own folder (mode 0700) and normally empty: not a part worth flagging
			if lf, err := os.Lstat(filepath.Join(p, "lost+found")); err == nil && lf.IsDir() && it.Unreadable > 0 {
				it.Unreadable--
			}
		}
		d.Servers = append(d.Servers, it)
	}

	s.setPhase("Backups")
	for _, id := range dirNames(filepath.Join(root, "backups")) {
		p := filepath.Join(root, "backups", id)
		if !isDir(p) {
			continue
		}
		n := w.Measure(p, 0)
		d.Backups = append(d.Backups, Item{ID: id, Bytes: n.Bytes, Files: n.Files, Count: int(n.Files), Unreadable: n.Unreadable})
	}

	s.setPhase("Databases and Java")
	for _, id := range dirNames(filepath.Join(root, "services")) {
		if p := filepath.Join(root, "services", id); isDir(p) {
			n := w.Measure(p, 0)
			d.Services = append(d.Services, Item{ID: id, Bytes: n.Bytes, Files: n.Files, Unreadable: n.Unreadable})
		}
	}
	for _, id := range dirNames(filepath.Join(root, "java")) {
		if p := filepath.Join(root, "java", id); isDir(p) {
			n := w.Measure(p, 0)
			d.Java = append(d.Java, Item{ID: id, Bytes: n.Bytes, Files: n.Files, Unreadable: n.Unreadable})
		}
	}
	if p := filepath.Join(root, "console"); isDir(p) {
		n := w.Measure(p, 0)
		d.Console = Item{ID: "console", Bytes: n.Bytes, Files: n.Files}
	}
	if p := filepath.Join(root, "import"); isDir(p) {
		d.Import = w.Measure(p, 1)
	}

	known := map[string]bool{"servers": true, "backups": true, "services": true, "java": true, "console": true, "import": true, "quota": true}
	for _, n := range dirNames(root) {
		if known[n] {
			continue
		}
		m := w.Measure(filepath.Join(root, n), 0)
		d.Other.Bytes += m.Bytes
		d.Other.Files += m.Files
		d.Other.Count++
	}

	for _, list := range [][]Item{d.Backups, d.Services, d.Java} {
		for _, it := range list {
			d.Physical += it.Bytes
		}
	}
	for _, it := range d.Servers {
		if it.Mounted {
			continue // its image is counted under Quota
		}
		d.Physical += it.Bytes
	}
	d.Physical += d.Quota.Bytes + d.Console.Bytes + d.Other.Bytes
	if d.Import != nil {
		d.Physical += d.Import.Bytes
	}
	for _, list := range [][]Item{d.Servers, d.Backups, d.Services, d.Java} {
		sort.Slice(list, func(i, j int) bool { return list[i].Bytes > list[j].Bytes })
	}
	return d
}

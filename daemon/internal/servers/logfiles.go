package servers

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/xii69/enderite/daemon/internal/quota"
)

// Reading a server's own log files (logs/latest.log and the packed older ones) and searching its text files. Both are bounded in
// time, in what they read and in what they answer.
const (
	logsDir            = "logs"
	maxLogScan         = int64(256) << 20 // a plain log file
	maxLogUnpacked     = int64(64) << 20  // what a .gz may unpack to
	MaxLogLines        = 5000
	maxTextAnswer      = 2 << 20 // bytes of text in one answer
	maxTextLine        = 8 << 10 // a longer line is cut
	readTimeout        = 10 * time.Second
	MaxGrepMatches     = 1000
	maxGrepFile        = 5 << 20
	maxGrepFiles       = 50_000
	grepSnippet        = 300
	concurrentSearches = 2
)

var logNameRe = regexp.MustCompile(`(?i)^[^/\\\x00]+\.(log|txt)(\.\d{1,4})?(\.gz)?$`)

type LogFile struct {
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	Modified   string `json:"modified"`
	Compressed bool   `json:"compressed"`
}

// LogFiles lists the log files in logs/, newest first.
func (m *Manager) LogFiles(id string) ([]LogFile, error) {
	es, err := m.ListFiles(id, logsDir)
	if errors.Is(err, noSuchFile{}) || errors.Is(err, ErrNotFound) {
		if cerr := m.CheckDisk(id); cerr != nil {
			return nil, cerr
		}
		return []LogFile{}, nil // never started, or a program that logs elsewhere
	}
	if err != nil {
		return nil, err
	}
	out := []LogFile{}
	for _, e := range es {
		if e.Type == "file" && logNameRe.MatchString(e.Name) {
			out = append(out, LogFile{Name: e.Name, Size: e.Size, Modified: e.Modified, Compressed: isGz(e.Name)})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Modified > out[j].Modified })
	return out, nil
}

func isGz(name string) bool { return strings.HasSuffix(strings.ToLower(name), ".gz") }

// LogRange says which lines of a log file to read. From and To are times of day in seconds as printed in the log (-1: open).
type LogRange struct {
	FromLine int
	Lines    int
	From, To int
}

type LogPart struct {
	Name       string `json:"name"`
	Compressed bool   `json:"compressed"`
	// FromLine is the number of the first line in Lines (counted from 1).
	FromLine int      `json:"fromLine"`
	Lines    []string `json:"lines"`
	// NextLine continues where this answer stopped; nil when there is nothing more.
	NextLine *int `json:"nextLine"`
	// Incomplete says why the rest of the file could not be read, "" when it could.
	Incomplete string `json:"incomplete,omitempty"`
}

// ParseClock reads "HH:MM" or "HH:MM:SS" as seconds since midnight; end makes "HH:MM" mean the end of that minute.
func ParseClock(s string, end bool) (int, error) {
	var h, m, sec int
	switch len(s) {
	case 5:
		if _, err := fmt.Sscanf(s, "%2d:%2d", &h, &m); err != nil || s[2] != ':' {
			return 0, fmt.Errorf("%w: a time looks like 14:30 or 14:30:15", ErrInvalidPath)
		}
		if end {
			sec = 59
		}
	case 8:
		if _, err := fmt.Sscanf(s, "%2d:%2d:%2d", &h, &m, &sec); err != nil || s[2] != ':' || s[5] != ':' {
			return 0, fmt.Errorf("%w: a time looks like 14:30 or 14:30:15", ErrInvalidPath)
		}
	default:
		return 0, fmt.Errorf("%w: a time looks like 14:30 or 14:30:15", ErrInvalidPath)
	}
	if h < 0 || h > 23 || m < 0 || m > 59 || sec < 0 || sec > 59 {
		return 0, fmt.Errorf("%w: a time looks like 14:30 or 14:30:15", ErrInvalidPath)
	}
	return h*3600 + m*60 + sec, nil
}

var clockRe = regexp.MustCompile(`(?:^|[^0-9:])([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9])`)

// lineClock finds the time of day at the start of a log line ("[14:30:15 INFO]: …", "[21Dec2026 14:30:15.123] …"), or -1.
func lineClock(l string) int {
	if len(l) > 64 {
		l = l[:64]
	}
	g := clockRe.FindStringSubmatch(l)
	if g == nil {
		return -1
	}
	d := func(s string) int { return int(s[0]-'0')*10 + int(s[1]-'0') }
	return d(g[1])*3600 + d(g[2])*60 + d(g[3])
}

// eachLine calls fn for every line until it returns false. Long lines are cut; invalid UTF-8 is replaced. ctx bounds the time.
func eachLine(ctx context.Context, r io.Reader, fn func(n int, line []byte) bool) error {
	br := lineReaders.Get().(*bufio.Reader)
	br.Reset(r)
	defer func() { br.Reset(nil); lineReaders.Put(br) }()
	return readLines(ctx, br, fn)
}

// lineReaders are reused: a search opens tens of thousands of files.
var lineReaders = sync.Pool{New: func() any { return bufio.NewReaderSize(nil, 64<<10) }}

func readLines(ctx context.Context, br *bufio.Reader, fn func(n int, line []byte) bool) error {
	line := make([]byte, 0, 1024)
	n := 0
	cut := false
	for {
		part, err := br.ReadSlice('\n')
		if room := maxTextLine - len(line); len(part) > room {
			line = append(line, part[:room]...)
			cut = true
		} else {
			line = append(line, part...)
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if len(line) > 0 || err == nil {
			n++
			l := bytes.TrimRight(line, "\r\n")
			if cut {
				l = append(l, "…"...)
			}
			if !fn(n, l) {
				return nil
			}
			if n%1024 == 0 && ctx.Err() != nil {
				return ctx.Err()
			}
		}
		line, cut = line[:0], false
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// cappedReader stops with errCapped once more than n bytes were read, so a small archive cannot unpack without end.
type cappedReader struct {
	r io.Reader
	n int64
}

var errCapped = errors.New("size limit reached")

func (c *cappedReader) Read(p []byte) (int, error) {
	if c.n <= 0 {
		// exactly at the limit is fine when nothing follows
		var one [1]byte
		if n, err := c.r.Read(one[:]); n == 0 {
			return 0, err
		}
		return 0, errCapped
	}
	if int64(len(p)) > c.n {
		p = p[:c.n]
	}
	n, err := c.r.Read(p)
	c.n -= int64(n)
	return n, err
}

// ReadLog returns a part of one file in logs/. Lines are counted from 1 in the unpacked text. With From, reading starts at the
// first line printed at or after that time; with To, it ends before the first later line. A line without a time (a stack trace)
// belongs to the one above it.
func (m *Manager) ReadLog(ctx context.Context, id, name string, rg LogRange) (*LogPart, error) {
	if !logNameRe.MatchString(name) {
		return nil, fmt.Errorf("%w: not the name of a log file", ErrInvalidPath)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := openRegular(root, path.Join(logsDir, name))
	if err != nil {
		return nil, wrapFS(err)
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: not a regular file", ErrInvalidPath)
	}
	out := &LogPart{Name: name, Compressed: isGz(name), Lines: []string{}}
	limit := maxLogScan
	if m.LogScanBytes > 0 {
		limit = m.LogScanBytes
	}
	var src io.Reader = f
	if out.Compressed {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return nil, fmt.Errorf("%w: not a valid gzip file", ErrInvalidPath)
		}
		defer gz.Close()
		src = gz
		limit = min(limit, maxLogUnpacked)
	}
	if rg.FromLine < 1 {
		rg.FromLine = 1
	}
	if rg.Lines < 1 || rg.Lines > MaxLogLines {
		rg.Lines = 500
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	clock := -1
	started := rg.From < 0
	size := 0
	err = eachLine(ctx, &cappedReader{r: src, n: limit}, func(n int, line []byte) bool {
		if rg.From >= 0 || rg.To >= 0 {
			if c := lineClock(string(line)); c >= 0 {
				clock = c
			}
			late := rg.To >= 0 && clock > rg.To
			if !started && clock >= rg.From && !late {
				started = true
			}
			if late && (started && rg.From >= 0 || len(out.Lines) > 0) {
				return false
			}
			if !started || late {
				return true
			}
		}
		if n < rg.FromLine {
			return true
		}
		if len(out.Lines) >= rg.Lines || size+len(line) > maxTextAnswer {
			out.NextLine = &n
			return false
		}
		if len(out.Lines) == 0 {
			out.FromLine = n
		}
		out.Lines = append(out.Lines, strings.ToValidUTF8(string(line), "\uFFFD"))
		size += len(line)
		return true
	})
	switch {
	case err == nil:
	case errors.Is(err, errCapped):
		out.Incomplete = fmt.Sprintf("only the first %d MiB of the file are read", limit>>20)
	case errors.Is(err, context.DeadlineExceeded):
		out.Incomplete = "reading took too long"
	case errors.Is(err, context.Canceled):
		return nil, err
	case out.Compressed:
		out.Incomplete = "the archive is damaged or still being written"
	default:
		return nil, err
	}
	return out, nil
}

// ───────── search inside files ─────────

type GrepMatch struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

type GrepResult struct {
	Matches []GrepMatch `json:"matches"`
	Files   int         `json:"filesSearched"`
	// Skipped counts files that were not searched: binary, too large or unreadable.
	Skipped int `json:"filesSkipped"`
	// Stopped is "" when everything was searched, otherwise the limit that ended the search: matches, time or files.
	Stopped string `json:"stopped"`
}

// Grep searches text files at or below rel for a literal text. glob filters on the file name, or on the whole path when it
// contains a slash.
func (m *Manager) Grep(ctx context.Context, id, rel, query, glob string, ignoreCase bool, max int) (*GrepResult, error) {
	if query == "" || len(query) > 200 || strings.ContainsAny(query, "\r\n\x00") {
		return nil, fmt.Errorf("%w: search for 1 to 200 characters on one line", ErrInvalidPath)
	}
	if _, err := path.Match(glob, ""); err != nil {
		return nil, fmt.Errorf("%w: the name pattern is not valid", ErrInvalidPath)
	}
	if max < 1 || max > MaxGrepMatches {
		max = 200
	}
	rel, err := CleanPath(rel)
	if err != nil {
		return nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if _, err := root.Lstat(rel); err != nil {
		return nil, wrapFS(err)
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	res := &GrepResult{Matches: []GrepMatch{}}
	select {
	case m.searches <- struct{}{}:
		defer func() { <-m.searches }()
	case <-ctx.Done():
		res.Stopped = "time" // other searches kept the node busy
		return res, nil
	}
	needle := []byte(query)
	if ignoreCase {
		needle = bytes.ToLower(needle)
	}
	if err := m.search(ctx, id, root, rel, glob, needle, ignoreCase, max, res); err != nil {
		return nil, err
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return nil, ctx.Err()
	}
	return res, nil
}

// grepDir is an open folder, closed when the last search of a file in it is done. Opening files inside it saves resolving
// the whole path again for every file.
type grepDir struct {
	root *os.Root
	refs atomic.Int32
}

func (d *grepDir) release() {
	if d.refs.Add(-1) == 0 {
		d.root.Close()
	}
}

type grepTask struct {
	dir        *grepDir
	name, path string
	found      GrepResult // what this one file adds
	done       chan struct{}
}

// search walks rel in name order and searches several files at once. The results are put together in walking order, so the
// answer is the same as searching one file after the other.
func (m *Manager) search(ctx context.Context, id string, root *os.Root, rel, glob string, needle []byte, ignoreCase bool, max int, res *GrepResult) error {
	info, err := root.Lstat(rel)
	if err != nil {
		return wrapFS(err)
	}
	workers := min(4, runtime.NumCPU())
	stopCtx, stop := context.WithCancel(ctx)
	defer stop()
	work := make(chan *grepTask, workers)
	order := make(chan *grepTask, 4*workers) // bounds how far the walk runs ahead
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for t := range work {
				if stopCtx.Err() == nil {
					grepFile(stopCtx, t.dir.root, t.name, t.path, needle, ignoreCase, max, &t.found)
				}
				t.dir.release()
				close(t.done)
			}
		}()
	}

	tooMany := false
	go func() {
		defer close(order)
		defer close(work)
		seen := 0
		queue := func(d *grepDir, name, p string) bool {
			if seen++; seen > maxGrepFiles {
				tooMany = true
				return false
			}
			if glob != "" {
				n := name
				if strings.Contains(glob, "/") {
					n = p
				}
				if ok, _ := path.Match(strings.TrimPrefix(glob, "/"), n); !ok {
					return true
				}
			}
			t := &grepTask{dir: d, name: name, path: p, done: make(chan struct{})}
			select {
			case order <- t:
			case <-stopCtx.Done():
				return false
			}
			d.refs.Add(1)
			work <- t // the workers drain this even after stop
			return true
		}
		var walk func(parent *os.Root, name, p string, depth int) bool
		walk = func(parent *os.Root, name, p string, depth int) bool {
			if stopCtx.Err() != nil {
				return false
			}
			if depth > maxDepth {
				return true
			}
			sub, err := parent.OpenRoot(name)
			if err != nil {
				return true
			}
			d := &grepDir{root: sub}
			d.refs.Store(1)
			defer d.release()
			f, err := sub.Open(".")
			if err != nil {
				return true
			}
			entries, _ := f.ReadDir(-1)
			f.Close()
			slices.SortFunc(entries, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
			for _, e := range entries {
				n := e.Name()
				if p == "." && quota.Reserved(m.Dir(id), n) {
					continue
				}
				switch {
				case e.IsDir():
					if !walk(sub, n, path.Join(p, n), depth+1) {
						return false
					}
				case e.Type().IsRegular():
					if !queue(d, n, path.Join(p, n)) {
						return false
					}
				}
			}
			return true
		}
		switch {
		case info.IsDir():
			walk(root, rel, rel, 1)
		case info.Mode().IsRegular():
			sub, err := root.OpenRoot(path.Dir(rel))
			if err != nil {
				return
			}
			d := &grepDir{root: sub}
			d.refs.Store(1)
			defer d.release()
			queue(d, path.Base(rel), rel)
		}
	}()

	matchesFull := false
	for t := range order {
		<-t.done
		if matchesFull || ctx.Err() != nil {
			continue
		}
		res.Files += t.found.Files
		res.Skipped += t.found.Skipped
		full := t.found.Stopped == "matches"
		for _, mt := range t.found.Matches {
			if len(res.Matches) >= max {
				full = true
				break
			}
			res.Matches = append(res.Matches, mt)
		}
		if full {
			matchesFull = true
			stop()
		}
	}
	wg.Wait()
	switch {
	case matchesFull:
		res.Stopped = "matches"
	case ctx.Err() != nil:
		res.Stopped = "time"
	case tooMany:
		res.Stopped = "files"
	}
	return nil
}

func grepFile(ctx context.Context, root *os.Root, name, p string, needle []byte, ignoreCase bool, max int, res *GrepResult) {
	f, err := openRegular(root, name)
	if err != nil {
		res.Skipped++
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxGrepFile {
		res.Skipped++
		return
	}
	br := lineReaders.Get().(*bufio.Reader)
	br.Reset(io.LimitReader(f, maxGrepFile))
	defer func() { br.Reset(nil); lineReaders.Put(br) }()
	if head, _ := br.Peek(8000); bytes.IndexByte(head, 0) >= 0 {
		res.Skipped++
		return
	}
	res.Files++
	_ = readLines(ctx, br, func(n int, line []byte) bool {
		hay := line
		if ignoreCase {
			hay = bytes.ToLower(line)
		}
		i := bytes.Index(hay, needle)
		if i < 0 {
			return true
		}
		if len(res.Matches) >= max {
			res.Stopped = "matches"
			return false
		}
		res.Matches = append(res.Matches, GrepMatch{Path: p, Line: n, Text: snippet(line, i)})
		return true
	})
}

// snippet cuts a long line down to the part around the match.
func snippet(line []byte, at int) string {
	if len(line) > grepSnippet {
		from := min(max(0, at-grepSnippet/3), len(line)-1)
		for from > 0 && !utf8.RuneStart(line[from]) {
			from--
		}
		to := min(len(line), from+grepSnippet)
		for to < len(line) && !utf8.RuneStart(line[to]) {
			to++
		}
		s := string(line[from:to])
		if from > 0 {
			s = "…" + s
		}
		if to < len(line) {
			s += "…"
		}
		return strings.ToValidUTF8(s, "\uFFFD")
	}
	return strings.ToValidUTF8(string(line), "\uFFFD")
}

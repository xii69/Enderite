package servers

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

// Copies kept before an upload, an extraction or a deletion replaces or removes files, so a mistake can be undone.
//
// They live in <dataRoot>/file-copies/<server>/<copy>/, outside the server's folder: the server and its plugins cannot touch
// them and they do not count towards its disk limit. In return their size is capped here. A copy that does not fit is not made,
// the operation goes ahead, and the answer says so: refusing to delete a 20 GB world because it cannot be copied would be worse.
const (
	defaultCopyMaxBytes  = int64(256) << 20 // one operation
	defaultCopiesMax     = int64(1) << 30   // all copies of a server; the oldest go first
	copiesMaxAge         = 14 * 24 * time.Hour
	copiesMaxCount       = 500
	copiesKeepFree       = int64(2) << 30 // never fill the node's disk with copies
	copyListedPaths      = 20
	copyDetailFiles      = 5000
	copyUnfinishedMaxAge = time.Hour
	copiesSweepEvery     = 6 * time.Hour
)

var copyIDRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// FileCopy describes one kept copy.
type FileCopy struct {
	ID        string   `json:"id"`
	Action    string   `json:"action"` // upload | extract | delete | restore: what replaced or removed the files
	CreatedAt string   `json:"createdAt"`
	Paths     []string `json:"paths"` // what was replaced or removed (the first ones)
	PathCount int      `json:"pathCount"`
	Files     int      `json:"files"`
	Bytes     int64    `json:"bytes"`
	// NotKept counts files that were replaced or removed without a copy because a limit was reached.
	NotKept int `json:"notKept"`
}

// KeptCopy is how an operation reports its copy. Copy is nil when there was nothing to keep or it could not be kept; Note says why.
type KeptCopy struct {
	Copy *FileCopy `json:"copy"`
	Note string    `json:"copyNote,omitempty"`
}

func (m *Manager) copiesDir(id string) string { return filepath.Join(m.Root, "file-copies", id) }

func (m *Manager) copyLimits() (one, all int64) {
	one, all = m.CopyMaxBytes, m.CopiesMaxBytes
	if one <= 0 {
		one = defaultCopyMaxBytes
	}
	if all <= 0 {
		all = defaultCopiesMax
	}
	return one, all
}

// copyKeeper collects the files one operation is about to replace or remove. A nil keeper keeps nothing. Failing to keep a file
// never stops the operation; it is counted and explained in the result.
type copyKeeper struct {
	m    *Manager
	id   string
	dir  string // <copies>/<copy>
	meta FileCopy
	data *os.Root // <dir>/data, opened when the first file is kept
	note string
}

// newKeeper prepares a copy with an id chosen by the caller. Several operations may share an id (deleting a selection is one
// request per item); they then add to the same copy.
func (m *Manager) newKeeper(id, copyID, action string) (*copyKeeper, error) {
	if copyID == "" {
		return nil, nil
	}
	if !ValidID(id) || !copyIDRe.MatchString(copyID) {
		return nil, fmt.Errorf("%w: bad copy id", ErrInvalidPath)
	}
	k := &copyKeeper{m: m, id: id, dir: filepath.Join(m.copiesDir(id), copyID)}
	k.meta = FileCopy{ID: copyID, Action: action, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Paths: []string{}}
	if old, err := readCopyMeta(k.dir); err == nil {
		if old.Action != action {
			return nil, fmt.Errorf("%w: that copy id is already used", ErrConflict)
		}
		k.meta = *old
	}
	return k, nil
}

func (k *copyKeeper) skip(n int, why string) {
	k.meta.NotKept += n
	if k.note == "" {
		k.note = why
	}
}

func (k *copyKeeper) name(rel string) {
	k.meta.PathCount++
	if len(k.meta.Paths) < copyListedPaths {
		k.meta.Paths = append(k.meta.Paths, rel)
	}
}

// room says why n more bytes cannot be kept, or "".
func (k *copyKeeper) room(n int64) string {
	one, _ := k.m.copyLimits()
	if k.meta.Bytes+n > one {
		return fmt.Sprintf("larger than the %d MiB kept per action", one>>20)
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(k.m.Root, &st); err == nil && int64(st.Bavail)*st.Bsize-n < copiesKeepFree {
		return "the node's disk is almost full"
	}
	return ""
}

func (k *copyKeeper) open() error {
	if k.data != nil {
		return nil
	}
	d := filepath.Join(k.dir, "data")
	if err := os.MkdirAll(d, 0o700); err != nil {
		return err
	}
	r, err := os.OpenRoot(d)
	k.data = r
	return err
}

// keepFile copies one regular file that is about to be replaced.
func (k *copyKeeper) keepFile(root *os.Root, rel string) {
	if k == nil {
		return
	}
	st, err := root.Lstat(rel)
	if err != nil || !st.Mode().IsRegular() {
		return
	}
	k.name(rel)
	if why := k.room(st.Size()); why != "" {
		k.skip(1, why)
		return
	}
	if err := k.copyIn(root, rel, st); err != nil {
		log.Printf("file copy %s of %s: %v", rel, k.id, err)
		k.skip(1, "a file could not be copied")
	}
}

// keepTree copies a file or folder that is about to be deleted: all of it or, when it is too large, none of it.
func (k *copyKeeper) keepTree(root *os.Root, rel string) {
	if k == nil {
		return
	}
	if _, err := root.Lstat(rel); err != nil {
		return
	}
	k.name(rel)
	entries := 0
	size, err := walkSize(root, rel, 1, &entries)
	why := "a file could not be copied"
	if err == nil {
		why = k.room(size)
	}
	if why != "" {
		k.skip(entries, why)
		return
	}
	k.tree(root, rel, 1)
}

func (k *copyKeeper) tree(root *os.Root, rel string, depth int) {
	st, err := root.Lstat(rel)
	if err != nil || depth > maxDepth {
		return
	}
	switch {
	case st.IsDir():
		if err = k.open(); err == nil {
			err = k.data.MkdirAll(rel, 0o700)
		}
		if err != nil {
			k.skip(1, "a file could not be copied")
			return
		}
		d, err := root.Open(rel)
		if err != nil {
			k.skip(1, "a file could not be copied")
			return
		}
		names, _ := d.Readdirnames(-1)
		d.Close()
		for _, n := range names {
			k.tree(root, path.Join(rel, n), depth+1)
		}
	case st.Mode().IsRegular():
		if why := k.room(st.Size()); why != "" { // it grew since it was measured
			k.skip(1, why)
		} else if err := k.copyIn(root, rel, st); err != nil {
			log.Printf("file copy %s of %s: %v", rel, k.id, err)
			k.skip(1, "a file could not be copied")
		}
	default:
		k.skip(1, "links and special files are not kept")
	}
}

func (k *copyKeeper) copyIn(root *os.Root, rel string, st os.FileInfo) error {
	if err := k.open(); err != nil {
		return err
	}
	src, err := openRegular(root, rel)
	if err != nil {
		return err
	}
	defer src.Close()
	if now, err := src.Stat(); err != nil || !now.Mode().IsRegular() {
		return errors.New("no longer a regular file")
	}
	if err := k.data.MkdirAll(path.Dir(rel), 0o700); err != nil {
		return err
	}
	// The permissions are kept for restoring; the folder above is closed to everyone but the daemon.
	dst, err := k.data.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, st.Mode().Perm()|0o600)
	if errors.Is(err, fs.ErrExist) {
		return nil // an archive that holds a name twice: the first copy is the original
	}
	if err != nil {
		return err
	}
	n, err := io.Copy(dst, io.LimitReader(src, st.Size()))
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = k.data.Remove(rel)
		return err
	}
	_ = k.data.Chtimes(rel, st.ModTime(), st.ModTime())
	k.meta.Files++
	k.meta.Bytes += n
	return nil
}

// finish writes the description and drops old copies. It returns what to report.
func (k *copyKeeper) finish() KeptCopy {
	if k == nil {
		return KeptCopy{}
	}
	kept := k.data != nil
	if kept {
		k.data.Close()
	} else if _, err := os.Stat(k.dir); err != nil {
		return KeptCopy{Note: k.note} // nothing was replaced, or nothing fitted
	}
	b, _ := json.Marshal(k.meta)
	tmp := filepath.Join(k.dir, "meta.tmp")
	err := os.WriteFile(tmp, b, 0o600)
	if err == nil {
		err = os.Rename(tmp, filepath.Join(k.dir, "meta.json"))
	}
	if err != nil {
		log.Printf("file copy of %s: %v", k.id, err)
		_ = os.RemoveAll(k.dir)
		return KeptCopy{Note: "a file could not be copied"}
	}
	k.m.pruneCopies(k.id, k.meta.ID)
	c := k.meta
	return KeptCopy{Copy: &c, Note: k.note}
}

func readCopyMeta(dir string) (*FileCopy, error) {
	b, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		return nil, err
	}
	var c FileCopy
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

// copies returns the finished copies of a server, newest first.
func (m *Manager) copies(id string) []FileCopy {
	out := []FileCopy{}
	es, _ := os.ReadDir(m.copiesDir(id))
	for _, e := range es {
		if !e.IsDir() || !copyIDRe.MatchString(e.Name()) {
			continue
		}
		if c, err := readCopyMeta(filepath.Join(m.copiesDir(id), e.Name())); err == nil {
			c.ID = e.Name()
			out = append(out, *c)
		}
	}
	at := func(c FileCopy) time.Time { t, _ := time.Parse(time.RFC3339Nano, c.CreatedAt); return t }
	sort.SliceStable(out, func(i, j int) bool { return at(out[i]).After(at(out[j])) })
	return out
}

// pruneCopies removes copies that are too old, too many or do not fit, oldest first, and leftovers of interrupted ones.
// current (may be "") is never removed.
func (m *Manager) pruneCopies(id, current string) {
	dir := m.copiesDir(id)
	_, all := m.copyLimits()
	var total int64
	finished := map[string]bool{}
	for i, c := range m.copies(id) {
		finished[c.ID] = true
		total += c.Bytes
		t, err := time.Parse(time.RFC3339Nano, c.CreatedAt)
		if c.ID != current && (total > all || i >= copiesMaxCount || err != nil || time.Since(t) > copiesMaxAge) {
			total -= c.Bytes
			_ = os.RemoveAll(filepath.Join(dir, c.ID))
		}
	}
	es, _ := os.ReadDir(dir)
	for _, e := range es {
		if finished[e.Name()] || e.Name() == current {
			continue
		}
		if st, err := e.Info(); err == nil && time.Since(st.ModTime()) > copyUnfinishedMaxAge {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
}

// sweepCopies applies the age limit on servers nobody is working on.
func (m *Manager) sweepCopies() {
	es, _ := os.ReadDir(filepath.Join(m.Root, "file-copies"))
	for _, e := range es {
		if ValidID(e.Name()) {
			m.pruneCopies(e.Name(), "")
		}
	}
}

// ListCopies returns the kept copies of a server, newest first.
func (m *Manager) ListCopies(id string) ([]FileCopy, error) {
	if !ValidID(id) {
		return nil, fmt.Errorf("invalid server id")
	}
	return m.copies(id), nil
}

var errNoCopy = fmt.Errorf("%w: that copy no longer exists", noSuchFile{})

func (m *Manager) openCopy(id, copyID string) (*FileCopy, *os.Root, error) {
	if !ValidID(id) || !copyIDRe.MatchString(copyID) {
		return nil, nil, errNoCopy
	}
	dir := filepath.Join(m.copiesDir(id), copyID)
	c, err := readCopyMeta(dir)
	if err != nil {
		return nil, nil, errNoCopy
	}
	r, err := os.OpenRoot(filepath.Join(dir, "data"))
	if err != nil {
		return nil, nil, errNoCopy
	}
	return c, r, nil
}

// CopyFile is one file of a copy.
type CopyFile struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

// CopyFiles lists the files of a copy (truncated when there are very many).
func (m *Manager) CopyFiles(id, copyID string) (*FileCopy, []CopyFile, bool, error) {
	c, r, err := m.openCopy(id, copyID)
	if err != nil {
		return nil, nil, false, err
	}
	defer r.Close()
	out := []CopyFile{}
	more := false
	err = fs.WalkDir(r.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if len(out) >= copyDetailFiles {
			more = true
			return fs.SkipAll
		}
		st, err := d.Info()
		if err != nil {
			return err
		}
		out = append(out, CopyFile{Path: p, Size: st.Size()})
		return nil
	})
	return c, out, more, err
}

func (m *Manager) DeleteCopy(id, copyID string) error {
	_, r, err := m.openCopy(id, copyID)
	if err != nil {
		return err
	}
	r.Close()
	return os.RemoveAll(filepath.Join(m.copiesDir(id), copyID))
}

// RestoreResult is what putting a copy back did.
type RestoreResult struct {
	Files int   `json:"files"`
	Bytes int64 `json:"bytes"`
	KeptCopy
}

// RestoreCopy puts the files of a copy back where they were: all of them, or only those at or below paths. Files that exist
// now are only replaced with overwrite, and are then kept themselves under the copy id keep.
func (m *Manager) RestoreCopy(id, copyID string, paths []string, overwrite bool, keep string) (RestoreResult, error) {
	res := RestoreResult{}
	_, src, err := m.openCopy(id, copyID)
	if err != nil {
		return res, err
	}
	defer src.Close()
	want := make([]string, 0, len(paths))
	for _, p := range paths {
		c, err := CleanPath(p)
		if err != nil {
			return res, err
		}
		want = append(want, c)
	}
	wanted := func(p string) bool {
		if len(want) == 0 {
			return true
		}
		for _, w := range want {
			if w == "." || p == w || strings.HasPrefix(p, w+"/") {
				return true
			}
		}
		return false
	}
	root, err := m.openRoot(id)
	if err != nil {
		return res, err
	}
	defer root.Close()

	var dirs, files, clashes []string
	err = fs.WalkDir(src.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || p == "." || !wanted(p) {
			return err
		}
		st, serr := root.Lstat(p)
		if d.IsDir() {
			if serr == nil && !st.IsDir() {
				return fmt.Errorf("%w: %s is a folder in the copy but exists as something else now", ErrConflict, p)
			}
			dirs = append(dirs, p)
			return nil
		}
		if serr == nil {
			if !st.Mode().IsRegular() {
				return fmt.Errorf("%w: %s is a file in the copy but exists as something else now", ErrConflict, p)
			}
			clashes = append(clashes, p)
		}
		files = append(files, p)
		return nil
	})
	if err != nil {
		return res, err
	}
	if len(files)+len(dirs) == 0 {
		return res, fmt.Errorf("%w: the copy holds nothing at that path", noSuchFile{})
	}
	if len(clashes) > 0 && !overwrite {
		return res, fmt.Errorf("%w: %d file(s) exist again (for example %s). Choose overwrite to replace them", ErrConflict, len(clashes), clashes[0])
	}
	k, err := m.newKeeper(id, keep, "restore")
	if err != nil {
		return res, err
	}
	for _, d := range dirs {
		if err := m.ensureDir(root, d); err != nil {
			return res, err
		}
	}
	for _, p := range files {
		n, err := m.restoreFile(src, root, p, k)
		if err != nil {
			res.KeptCopy = k.finish()
			if errors.Is(err, syscall.ENOSPC) {
				err = fmt.Errorf("%w: the server's disk is full", ErrDiskFull)
			}
			return res, err
		}
		res.Files++
		res.Bytes += n
	}
	res.KeptCopy = k.finish()
	return res, nil
}

func (m *Manager) restoreFile(src, root *os.Root, p string, k *copyKeeper) (int64, error) {
	f, err := src.Open(p)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	if err := m.ensureDir(root, path.Dir(p)); err != nil {
		return 0, err
	}
	n, err := m.writeAtomicThen(root, p, f, st.Size(), nil, func() error { k.keepFile(root, p); return nil })
	if err != nil {
		return 0, err
	}
	_ = root.Chmod(p, st.Mode().Perm())
	_ = root.Chtimes(p, st.ModTime(), st.ModTime())
	return n, nil
}

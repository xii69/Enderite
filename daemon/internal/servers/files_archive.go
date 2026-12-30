package servers

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"strings"
	"syscall"

	"github.com/xii69/enderite/daemon/internal/pflate"
	"github.com/xii69/enderite/daemon/internal/quota"
)

// Archive, extract and copy operations. Like every other file operation they go through os.Root, so a symlink planted
// in the server directory cannot make them read or write outside it. Symlinks and special files are never archived,
// copied or created; archive entries are validated before anything is written.

const (
	MaxArchiveEntries = 200_000
	MaxExtractBytes   = int64(16) << 30
	maxDepth          = 64
)

// ExtractResult is what an extraction did.
type ExtractResult struct {
	Files   int   `json:"files"`
	Dirs    int   `json:"dirs"`
	Bytes   int64 `json:"bytes"`
	Skipped int   `json:"skipped"` // links, special files and entries Enderite does not create
	KeptCopy
}

type progressFn func(done, total int64)

func addProgress(p progressFn, done *int64, total int64, n int64) {
	*done += n
	if p != nil {
		p(*done, total)
	}
}

// ensureDir creates rel and its parents (not following symlinks out of the root).
func (m *Manager) ensureDir(root *os.Root, rel string) error {
	if rel == "." || rel == "" {
		return nil
	}
	cur := "."
	for _, part := range strings.Split(rel, "/") {
		if !validName(part) {
			return fmt.Errorf("%w: bad directory name", ErrInvalidPath)
		}
		cur = path.Join(cur, part)
		if st, err := root.Stat(cur); err == nil {
			if !st.IsDir() {
				return fmt.Errorf("%w: %s exists and is not a directory", ErrConflict, cur)
			}
			continue
		}
		if err := root.Mkdir(cur, 0o750); err != nil {
			return wrapFS(err)
		}
		if d, err := root.Open(cur); err == nil {
			m.chown(d)
			d.Close()
		}
	}
	return nil
}

// ───────── sizes ─────────

func walkSize(root *os.Root, rel string, depth int, entries *int) (int64, error) {
	if depth > maxDepth {
		return 0, errors.New("directory nesting is too deep")
	}
	st, err := root.Lstat(rel)
	if err != nil {
		return 0, wrapFS(err)
	}
	*entries++
	if *entries > MaxArchiveEntries {
		return 0, fmt.Errorf("%w: more than %d entries", ErrTooLarge, MaxArchiveEntries)
	}
	switch {
	case st.Mode().IsRegular():
		return st.Size(), nil
	case st.IsDir():
		d, err := root.Open(rel)
		if err != nil {
			return 0, wrapFS(err)
		}
		names, err := d.Readdirnames(-1)
		d.Close()
		if err != nil {
			return 0, err
		}
		var total int64
		for _, n := range names {
			s, err := walkSize(root, path.Join(rel, n), depth+1, entries)
			if err != nil {
				return 0, err
			}
			total += s
		}
		return total, nil
	}
	return 0, nil // links and special files are not archived
}

// cleanSources validates a selection: every path must exist, none may be nested in another, names must be unique.
func cleanSources(root *os.Root, paths []string) ([]string, error) {
	if len(paths) == 0 {
		return nil, fmt.Errorf("%w: nothing selected", ErrInvalidPath)
	}
	if len(paths) > 5000 {
		return nil, fmt.Errorf("%w: too many items selected", ErrInvalidPath)
	}
	out := make([]string, 0, len(paths))
	seen := map[string]bool{}
	for _, p := range paths {
		c, err := CleanPath(p)
		if err != nil {
			return nil, err
		}
		if c == "." {
			return nil, fmt.Errorf("%w: choose files or folders inside the server directory", ErrInvalidPath)
		}
		if _, err := root.Lstat(c); err != nil {
			return nil, wrapFS(err)
		}
		if seen[c] {
			continue
		}
		seen[c] = true
		out = append(out, c)
	}
	sort.Strings(out)
	names := map[string]string{}
	for i, c := range out {
		for _, o := range out[:i] {
			if strings.HasPrefix(c, o+"/") {
				return nil, fmt.Errorf("%w: %q is inside %q, which is also selected", ErrInvalidPath, c, o)
			}
		}
		if prev, dup := names[path.Base(c)]; dup {
			return nil, fmt.Errorf("%w: %q and %q have the same name", ErrConflict, prev, c)
		}
		names[path.Base(c)] = c
	}
	return out, nil
}

// ───────── zip ─────────

func (m *Manager) zipTree(root *os.Root, rel, name string, zw *zip.Writer, skip string, depth int, done *int64, total int64, p progressFn) error {
	if depth > maxDepth {
		return errors.New("directory nesting is too deep")
	}
	if rel == skip {
		return nil
	}
	st, err := root.Lstat(rel)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil // vanished while archiving
		}
		return wrapFS(err)
	}
	switch {
	case st.IsDir():
		h, err := zip.FileInfoHeader(st)
		if err != nil {
			return err
		}
		h.Name = name + "/"
		h.Method = zip.Store
		if _, err := zw.CreateHeader(h); err != nil {
			return err
		}
		d, err := root.Open(rel)
		if err != nil {
			return wrapFS(err)
		}
		names, err := d.Readdirnames(-1)
		d.Close()
		if err != nil {
			return err
		}
		sort.Strings(names)
		for _, n := range names {
			if err := m.zipTree(root, path.Join(rel, n), path.Join(name, n), zw, skip, depth+1, done, total, p); err != nil {
				return err
			}
		}
	case st.Mode().IsRegular():
		f, err := root.Open(rel)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return wrapFS(err)
		}
		defer f.Close()
		fst, err := f.Stat()
		if err != nil || !fst.Mode().IsRegular() {
			return nil
		}
		h, err := zip.FileInfoHeader(fst)
		if err != nil {
			return err
		}
		h.Name = name
		h.Method = zip.Deflate
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		// A file that grows while it is being read (a log) is cut at the size seen in the header.
		n, err := io.Copy(w, io.LimitReader(f, fst.Size()))
		addProgress(p, done, total, n)
		if err != nil {
			return err
		}
	}
	return nil
}

// ZipTo writes a zip of the selected paths (entries are named by the selected item's base name) to w.
// skip is a path inside the server that is left out (the archive being written).
func (m *Manager) ZipTo(id string, paths []string, w io.Writer, skip string, p progressFn) error {
	root, err := m.openRoot(id)
	if err != nil {
		return err
	}
	defer root.Close()
	srcs, err := cleanSources(root, paths)
	if err != nil {
		return err
	}
	var total int64
	entries := 0
	for _, s := range srcs {
		n, err := walkSize(root, s, 1, &entries)
		if err != nil {
			return err
		}
		total += n
	}
	zw := zip.NewWriter(w)
	zw.RegisterCompressor(zip.Deflate, func(out io.Writer) (io.WriteCloser, error) { return pflate.NewWriter(out, 5, pflate.Workers()), nil })
	var done int64
	for _, s := range srcs {
		if err := m.zipTree(root, s, path.Base(s), zw, skip, 1, &done, total, p); err != nil {
			return err
		}
	}
	return zw.Close()
}

// CreateZip builds dest (a .zip path inside the server) from paths, atomically.
func (m *Manager) CreateZip(id string, paths []string, dest string, p progressFn) (int64, error) {
	dest, err := CleanPath(dest)
	if err != nil {
		return 0, err
	}
	if dest == "." || !strings.HasSuffix(strings.ToLower(dest), ".zip") {
		return 0, fmt.Errorf("%w: the archive name must end in .zip", ErrInvalidPath)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return 0, err
	}
	if st, err := root.Lstat(dest); err == nil {
		root.Close()
		if st.IsDir() {
			return 0, fmt.Errorf("%w: a folder with that name exists", ErrConflict)
		}
		return 0, fmt.Errorf("%w: %s already exists", ErrConflict, dest)
	}
	root.Close()
	pr, pw := io.Pipe()
	go func() { pw.CloseWithError(m.ZipTo(id, paths, pw, dest, p)) }()
	root, err = m.openRoot(id)
	if err != nil {
		pr.CloseWithError(err)
		return 0, err
	}
	defer root.Close()
	n, err := m.writeAtomic(root, dest, pr, int64(1)<<42, nil)
	if err != nil {
		pr.CloseWithError(err) // stops the zip goroutine
	}
	return n, err
}

// ───────── extract ─────────

type archiveEntry struct {
	name string // cleaned, relative
	dir  bool
	size int64
	exec bool
	skip bool
}

func cleanEntryName(n string) (string, bool) {
	if n == "" || strings.ContainsAny(n, "\\\x00") || strings.HasPrefix(n, "/") || len(n) > maxPathLen {
		return "", false
	}
	c := path.Clean(n)
	if c == "." || c == ".." || strings.HasPrefix(c, "../") {
		return "", false
	}
	for _, part := range strings.Split(c, "/") {
		if !validName(part) {
			return "", false
		}
	}
	return c, true
}

// walkArchive calls fn for every entry. For zip, open streams one entry; for tar, the reader is only valid inside fn.
func walkArchive(root *os.Root, archive string, fn func(e archiveEntry, r io.Reader) error) error {
	f, err := root.Open(archive)
	if err != nil {
		return wrapFS(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return fmt.Errorf("%w: not a file", ErrInvalidPath)
	}
	lower := strings.ToLower(archive)
	switch {
	case strings.HasSuffix(lower, ".zip"):
		zr, err := zip.NewReader(f, st.Size())
		if err != nil {
			return fmt.Errorf("%w: not a valid zip file: %v", ErrInvalidPath, err)
		}
		if len(zr.File) > MaxArchiveEntries {
			return fmt.Errorf("%w: more than %d entries", ErrTooLarge, MaxArchiveEntries)
		}
		for _, zf := range zr.File {
			name, ok := cleanEntryName(zf.Name)
			mode := zf.Mode()
			e := archiveEntry{name: name, dir: zf.FileInfo().IsDir(), size: int64(zf.UncompressedSize64), exec: mode&0o111 != 0}
			if !ok || (!e.dir && !mode.IsRegular()) {
				e.skip = true
			}
			if e.skip || e.dir {
				if err := fn(e, nil); err != nil {
					return err
				}
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				return fmt.Errorf("%w: %s: %v", ErrInvalidPath, zf.Name, err)
			}
			err = fn(e, rc)
			rc.Close()
			if err != nil {
				return err
			}
		}
		return nil
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"), strings.HasSuffix(lower, ".tar"):
		var src io.Reader = f
		if !strings.HasSuffix(lower, ".tar") {
			gz, err := gzip.NewReader(f)
			if err != nil {
				return fmt.Errorf("%w: not a valid gzip file: %v", ErrInvalidPath, err)
			}
			defer gz.Close()
			src = gz
		}
		tr := tar.NewReader(src)
		count := 0
		for {
			h, err := tr.Next()
			if err == io.EOF {
				return nil
			}
			if err != nil {
				return fmt.Errorf("%w: damaged archive: %v", ErrInvalidPath, err)
			}
			if count++; count > MaxArchiveEntries {
				return fmt.Errorf("%w: more than %d entries", ErrTooLarge, MaxArchiveEntries)
			}
			name, ok := cleanEntryName(strings.TrimSuffix(h.Name, "/"))
			e := archiveEntry{name: name, dir: h.Typeflag == tar.TypeDir, size: h.Size, exec: h.FileInfo().Mode()&0o111 != 0}
			if !ok || (h.Typeflag != tar.TypeDir && h.Typeflag != tar.TypeReg) {
				e.skip = true
			}
			if err := fn(e, tr); err != nil {
				return err
			}
		}
	}
	return fmt.Errorf("%w: only .zip, .tar, .tar.gz and .tgz can be extracted", ErrInvalidPath)
}

// Extract unpacks archive into destDir. Without overwrite, extraction is refused up front if any file already exists.
func (m *Manager) Extract(id, archive, destDir string, overwrite bool, p progressFn) (ExtractResult, error) {
	return m.ExtractStrip(id, archive, destDir, overwrite, false, "", p)
}

// findWrapper returns the single top-level folder that every entry of the archive lives in, or "" when there is none
// (several top-level names, or a loose file at the top).
func findWrapper(root *os.Root, archive string) (string, error) {
	top := ""
	ok := true
	err := walkArchive(root, archive, func(e archiveEntry, r io.Reader) error {
		if e.skip {
			return nil
		}
		first, rest, nested := strings.Cut(e.name, "/")
		if !nested && !e.dir {
			ok = false
			return nil
		}
		_ = rest
		if top == "" {
			top = first
		} else if top != first {
			ok = false
		}
		return nil
	})
	if err != nil || !ok {
		return "", err
	}
	return top, nil
}

// walkStripped is walkArchive with the shared top-level folder removed from every name.
func walkStripped(root *os.Root, archive, top string, fn func(e archiveEntry, r io.Reader) error) error {
	if top == "" {
		return walkArchive(root, archive, fn)
	}
	return walkArchive(root, archive, func(e archiveEntry, r io.Reader) error {
		if !e.skip {
			if e.name == top {
				return nil // the wrapper folder itself
			}
			e.name = strings.TrimPrefix(e.name, top+"/")
		}
		return fn(e, r)
	})
}

// ExtractStrip is Extract; with strip, a single top-level folder that holds the whole archive is dropped, so a zip of
// "myserver/…" lands as the server's own files. With a copy id (keep), files it replaces are kept first.
func (m *Manager) ExtractStrip(id, archive, destDir string, overwrite, strip bool, keep string, p progressFn) (ExtractResult, error) {
	var res ExtractResult
	k, err := m.newKeeper(id, keep, "extract")
	if err != nil {
		return res, err
	}
	archive, err = CleanPath(archive)
	if err != nil {
		return res, err
	}
	destDir, err = CleanPath(destDir)
	if err != nil {
		return res, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return res, err
	}
	defer root.Close()
	reserved := func(name string) bool {
		return destDir == "." && quota.Reserved(m.Dir(id), strings.SplitN(name, "/", 2)[0])
	}
	top := ""
	if strip {
		if top, err = findWrapper(root, archive); err != nil {
			return res, err
		}
	}
	// pass 1: validate, add up sizes, find clashes
	var total int64
	var clashes []string
	n := 0
	err = walkStripped(root, archive, top, func(e archiveEntry, r io.Reader) error {
		if e.skip || reserved(e.name) {
			return nil
		}
		n++
		if !e.dir {
			total += e.size
			if total > MaxExtractBytes {
				return fmt.Errorf("%w: the archive unpacks to more than %d GiB", ErrTooLarge, MaxExtractBytes>>30)
			}
			if !overwrite {
				if st, err := root.Lstat(path.Join(destDir, e.name)); err == nil {
					if st.IsDir() {
						return fmt.Errorf("%w: %s is a folder here but a file in the archive", ErrConflict, e.name)
					}
					clashes = append(clashes, e.name)
				}
			}
		}
		return nil
	})
	if err != nil {
		return res, err
	}
	if n == 0 {
		return res, fmt.Errorf("%w: the archive is empty", ErrInvalidPath)
	}
	if len(clashes) > 0 {
		ex := clashes[0]
		return res, fmt.Errorf("%w: %d file(s) already exist (for example %s). Choose overwrite to replace them", ErrConflict, len(clashes), ex)
	}
	if err := m.ensureDir(root, destDir); err != nil {
		return res, err
	}
	var done int64
	err = walkStripped(root, archive, top, func(e archiveEntry, r io.Reader) error {
		if e.skip || reserved(e.name) {
			res.Skipped++
			return nil
		}
		target := path.Join(destDir, e.name)
		if e.dir {
			if err := m.ensureDir(root, target); err != nil {
				return err
			}
			res.Dirs++
			return nil
		}
		if err := m.ensureDir(root, path.Dir(target)); err != nil {
			return err
		}
		if st, err := root.Lstat(target); err == nil && !st.Mode().IsRegular() {
			return fmt.Errorf("%w: %s exists and is not a regular file", ErrConflict, target)
		}
		perm := os.FileMode(0o644)
		if e.exec {
			perm = 0o755
		}
		// write to a temp name and rename so a running server never sees half a file and a failure leaves the old one
		tmp := path.Join(path.Dir(target), tmpName())
		f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
		if err != nil {
			return wrapFS(err)
		}
		// never write more than the entry declared (a lying header cannot fill the disk) or than the global cap allows
		limit := e.size
		if remaining := MaxExtractBytes - res.Bytes; limit > remaining {
			limit = remaining
		}
		w, err := io.Copy(f, io.LimitReader(r, limit+1))
		if err == nil && w > limit {
			err = fmt.Errorf("%w: %s is larger than its header says", ErrTooLarge, e.name)
		}
		if err == nil {
			m.chown(f)
			err = f.Close()
		} else {
			f.Close()
		}
		if err != nil {
			_ = root.Remove(tmp)
			if errors.Is(err, syscall.ENOSPC) {
				return fmt.Errorf("%w: the server's disk is full", ErrDiskFull)
			}
			return err
		}
		l := m.writeLock(root)
		l.Lock()
		k.keepFile(root, target)
		err = renameInRoot(root, tmp, target)
		l.Unlock()
		if err != nil {
			_ = root.Remove(tmp)
			return err
		}
		res.Files++
		res.Bytes += w
		addProgress(p, &done, total, w)
		return nil
	})
	res.KeptCopy = k.finish()
	return res, err
}

func renameInRoot(root *os.Root, from, to string) error {
	sd, err := root.Open(path.Dir(from))
	if err != nil {
		return wrapFS(err)
	}
	defer sd.Close()
	td, err := root.Open(path.Dir(to))
	if err != nil {
		return wrapFS(err)
	}
	defer td.Close()
	return wrapFS(syscall.Renameat(int(sd.Fd()), path.Base(from), int(td.Fd()), path.Base(to)))
}

// ───────── copy ─────────

func (m *Manager) copyTree(root *os.Root, from, to string, depth int, done *int64, total int64, p progressFn) error {
	if depth > maxDepth {
		return errors.New("directory nesting is too deep")
	}
	st, err := root.Lstat(from)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return wrapFS(err)
	}
	switch {
	case st.IsDir():
		if err := root.Mkdir(to, 0o750); err != nil {
			return wrapFS(err)
		}
		if d, err := root.Open(to); err == nil {
			m.chown(d)
			d.Close()
		}
		d, err := root.Open(from)
		if err != nil {
			return wrapFS(err)
		}
		names, err := d.Readdirnames(-1)
		d.Close()
		if err != nil {
			return err
		}
		for _, n := range names {
			if err := m.copyTree(root, path.Join(from, n), path.Join(to, n), depth+1, done, total, p); err != nil {
				return err
			}
		}
	case st.Mode().IsRegular():
		src, err := root.Open(from)
		if err != nil {
			return wrapFS(err)
		}
		defer src.Close()
		dst, err := root.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, st.Mode().Perm())
		if err != nil {
			return wrapFS(err)
		}
		n, err := io.Copy(dst, src)
		if err == nil {
			m.chown(dst)
		}
		if cerr := dst.Close(); err == nil {
			err = cerr
		}
		addProgress(p, done, total, n)
		if err != nil {
			_ = root.Remove(to)
			if errors.Is(err, syscall.ENOSPC) {
				return fmt.Errorf("%w: the server's disk is full", ErrDiskFull)
			}
			return err
		}
	}
	return nil
}

// freeName finds "name", "name copy", "name copy 2"… that does not exist in dir.
func freeName(root *os.Root, dir, base string) (string, error) {
	ext := path.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	if strings.HasPrefix(base, ".") && ext == base {
		stem, ext = base, ""
	}
	for i := 0; i < 1000; i++ {
		n := base
		if i == 1 {
			n = stem + " copy" + ext
		} else if i > 1 {
			n = fmt.Sprintf("%s copy %d%s", stem, i, ext)
		}
		if _, err := root.Lstat(path.Join(dir, n)); errors.Is(err, fs.ErrNotExist) {
			return n, nil
		}
	}
	return "", fmt.Errorf("%w: could not find a free name for %s", ErrConflict, base)
}

// CopyPaths copies the selection into destDir; a name that is taken becomes "name copy". It returns the new paths.
func (m *Manager) CopyPaths(id string, paths []string, destDir string, p progressFn) ([]string, error) {
	destDir, err := CleanPath(destDir)
	if err != nil {
		return nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	srcs, err := cleanSources(root, paths)
	if err != nil {
		return nil, err
	}
	for _, s := range srcs {
		if destDir == s || strings.HasPrefix(destDir+"/", s+"/") {
			return nil, fmt.Errorf("%w: cannot copy %q into itself", ErrInvalidPath, s)
		}
	}
	if st, err := root.Stat(destDir); err != nil {
		return nil, wrapFS(err)
	} else if !st.IsDir() {
		return nil, fmt.Errorf("%w: the destination is not a folder", ErrInvalidPath)
	}
	var total int64
	entries := 0
	for _, s := range srcs {
		n, err := walkSize(root, s, 1, &entries)
		if err != nil {
			return nil, err
		}
		total += n
	}
	var done int64
	out := make([]string, 0, len(srcs))
	for _, s := range srcs {
		name, err := freeName(root, destDir, path.Base(s))
		if err != nil {
			return out, err
		}
		to := path.Join(destDir, name)
		if err := m.copyTree(root, s, to, 1, &done, total, p); err != nil {
			_ = removeAll(root, to, 0) // do not leave half a copy behind
			return out, err
		}
		out = append(out, to)
	}
	return out, nil
}

// CheckSelection reports whether paths form a valid selection (used before streaming a download).
func (m *Manager) CheckSelection(id string, paths []string) error {
	root, err := m.openRoot(id)
	if err != nil {
		return err
	}
	defer root.Close()
	_, err = cleanSources(root, paths)
	return err
}

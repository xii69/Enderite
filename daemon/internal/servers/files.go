package servers

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"github.com/xii69/enderite/daemon/internal/quota"
	"io"
	"log"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

// All file operations are confined to dataRoot/servers/<id> through os.Root, which resolves every path component
// relative to an open directory handle and refuses to follow symlinks out of it. That makes the confinement hold even
// when the Minecraft process (or a plugin) creates symlinks or races the daemon. Renames use renameat on directory
// handles that were themselves opened through the root.

var (
	ErrInvalidPath = errors.New("invalid path")
	ErrTooLarge    = errors.New("file is too large")
)

const (
	MaxEditBytes   = 2 << 20 // largest file the text editor will load or save
	MaxFileUpload  = 1 << 30
	maxListEntries = 5000
	maxPathLen     = 1024
)

type FileEntry struct {
	Name     string `json:"name"`
	Type     string `json:"type"` // file | dir | symlink | other
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	Mode     string `json:"mode"`
}

type FileContent struct {
	Path     string `json:"path"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	Binary   bool   `json:"binary"` // not valid UTF-8 text: content is omitted
	Content  string `json:"content"`
}

// CleanPath normalises a user-supplied path to a root-relative one ("." is the server directory itself).
func CleanPath(p string) (string, error) {
	if len(p) > maxPathLen || strings.ContainsRune(p, 0) || strings.ContainsRune(p, '\\') {
		return "", fmt.Errorf("%w: bad characters or too long", ErrInvalidPath)
	}
	p = path.Clean("/" + p)
	p = strings.TrimPrefix(p, "/")
	if p == "" {
		return ".", nil
	}
	return p, nil
}

func validName(n string) bool {
	return n != "" && n != "." && n != ".." && !strings.ContainsAny(n, "/\\\x00") && len(n) <= 255
}

// noSuchFile is a missing file or folder. It matches ErrNotFound (HTTP 404) but reads as what it is: the message of
// ErrNotFound talks about the server's container, which is misleading when only a path is missing.
type noSuchFile struct{}

func (noSuchFile) Error() string        { return "no such file or directory" }
func (noSuchFile) Is(target error) bool { return target == ErrNotFound }

func wrapFS(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, os.ErrNotExist):
		return noSuchFile{}
	case errors.Is(err, os.ErrExist):
		return fmt.Errorf("%w: already exists", ErrConflict)
	case strings.Contains(err.Error(), "escapes from parent") || errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.EXDEV):
		return fmt.Errorf("%w: path leaves the server directory", ErrInvalidPath)
	case errors.Is(err, syscall.ENOTDIR):
		return fmt.Errorf("%w: a path component is not a directory", ErrInvalidPath)
	}
	return err
}

func (m *Manager) openRoot(id string) (*os.Root, error) {
	if !ValidID(id) {
		return nil, fmt.Errorf("invalid server id")
	}
	if err := m.CheckDisk(id); err != nil {
		return nil, err
	}
	r, err := os.OpenRoot(m.Dir(id))
	if err != nil {
		return nil, wrapFS(err)
	}
	return r, nil
}

func (m *Manager) ids() (int, int, bool) {
	if os.Geteuid() != 0 {
		return 0, 0, false
	}
	parts := strings.SplitN(m.User, ":", 2)
	uid, err := strconv.Atoi(parts[0])
	if err != nil {
		return 0, 0, false
	}
	gid := uid
	if len(parts) == 2 {
		if g, err := strconv.Atoi(parts[1]); err == nil {
			gid = g
		}
	}
	return uid, gid, true
}

func (m *Manager) chown(f *os.File) {
	if uid, gid, ok := m.ids(); ok {
		_ = f.Chown(uid, gid)
	}
}

func typeOf(mode os.FileMode) string {
	switch {
	case mode.IsDir():
		return "dir"
	case mode&os.ModeSymlink != 0:
		return "symlink"
	case mode.IsRegular():
		return "file"
	}
	return "other"
}

func (m *Manager) ListFiles(id, rel string) ([]FileEntry, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	d, err := root.Open(rel)
	if err != nil {
		return nil, wrapFS(err)
	}
	defer d.Close()
	if st, err := d.Stat(); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("%w: not a directory", ErrInvalidPath)
	}
	names, err := d.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	if len(names) > maxListEntries {
		return nil, fmt.Errorf("directory has more than %d entries", maxListEntries)
	}
	out := make([]FileEntry, 0, len(names))
	for _, n := range names {
		if rel == "." && quota.Reserved(m.Dir(id), n) {
			continue // the mkfs lost+found of a hard-quota disk image: root-owned, not the user's
		}
		st, err := root.Lstat(path.Join(rel, n))
		if err != nil {
			continue // vanished between readdir and stat
		}
		out = append(out, FileEntry{Name: n, Type: typeOf(st.Mode()), Size: st.Size(), Modified: st.ModTime().UTC().Format(time.RFC3339), Mode: fmt.Sprintf("%04o", st.Mode().Perm())})
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Type == "dir") != (out[j].Type == "dir") {
			return out[i].Type == "dir"
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

func (m *Manager) ReadFile(id, rel string) (*FileContent, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := openRegular(root, rel)
	if err != nil {
		return nil, wrapFS(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: not a regular file", ErrInvalidPath)
	}
	if st.Size() > MaxEditBytes {
		return nil, fmt.Errorf("%w: %d bytes exceeds the %d byte editor limit; download it instead", ErrTooLarge, st.Size(), MaxEditBytes)
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxEditBytes+1))
	if err != nil {
		return nil, err
	}
	fc := &FileContent{Path: rel, Size: int64(len(b)), Modified: st.ModTime().UTC().Format(time.RFC3339)}
	if bytes.IndexByte(b, 0) >= 0 || !utf8.Valid(b) {
		fc.Binary = true
		return fc, nil
	}
	fc.Content = string(b)
	return fc, nil
}

// OpenDownload returns an open regular file for streaming; the caller closes it.
func (m *Manager) OpenDownload(id, rel string) (*os.File, os.FileInfo, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return nil, nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()
	f, err := openRegular(root, rel)
	if err != nil {
		return nil, nil, wrapFS(err)
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, nil, fmt.Errorf("%w: not a regular file", ErrInvalidPath)
	}
	return f, st, nil
}

// openRegular opens a file for reading without blocking. A plugin can plant a named pipe (FIFO) in its folder, and opening
// one for reading waits for a writer forever; O_NONBLOCK returns at once, and the caller then refuses anything that is not
// a regular file. The flag has no effect on regular files.
func openRegular(root *os.Root, rel string) (*os.File, error) {
	return root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
}

func tmpName() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return ".enderite-tmp-" + hex.EncodeToString(b)
}

// writeAtomic streams src into a temp file next to dest and renames it into place. check runs after the data is
// written and before the rename (used to verify upload hashes).
func (m *Manager) writeAtomic(root *os.Root, rel string, src io.Reader, limit int64, check func() error) (int64, error) {
	dir, base := path.Split(rel)
	dir = path.Clean(dir)
	if !validName(base) {
		return 0, fmt.Errorf("%w: bad file name", ErrInvalidPath)
	}
	if st, err := root.Lstat(rel); err == nil && st.IsDir() {
		return 0, fmt.Errorf("%w: a directory exists at that path", ErrConflict)
	}
	dfd, err := root.Open(dir)
	if err != nil {
		return 0, wrapFS(err)
	}
	defer dfd.Close()
	if st, err := dfd.Stat(); err != nil || !st.IsDir() {
		return 0, fmt.Errorf("%w: parent is not a directory", ErrInvalidPath)
	}
	perm := os.FileMode(0o644)
	if st, err := root.Lstat(rel); err == nil && st.Mode().IsRegular() {
		perm = st.Mode().Perm()
	}
	tmp := path.Join(dir, tmpName())
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return 0, wrapFS(err)
	}
	fail := func(e error) (int64, error) { f.Close(); _ = root.Remove(tmp); return 0, e }
	n, err := io.Copy(f, io.LimitReader(src, limit+1))
	if err != nil {
		return fail(fmt.Errorf("write failed: %w", err))
	}
	if n > limit {
		return fail(fmt.Errorf("%w: larger than %d bytes", ErrTooLarge, limit))
	}
	if check != nil {
		if err := check(); err != nil {
			return fail(err)
		}
	}
	if err := f.Sync(); err != nil {
		return fail(err)
	}
	m.chown(f)
	if err := f.Close(); err != nil {
		_ = root.Remove(tmp)
		return 0, err
	}
	if err := syscall.Renameat(int(dfd.Fd()), path.Base(tmp), int(dfd.Fd()), base); err != nil {
		_ = root.Remove(tmp)
		return 0, wrapFS(err)
	}
	return n, nil
}

func (m *Manager) WriteFile(id, rel string, content []byte) (int64, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return 0, err
	}
	if rel == "." {
		return 0, fmt.Errorf("%w: not a file", ErrInvalidPath)
	}
	if len(content) > MaxEditBytes {
		return 0, fmt.Errorf("%w: %d bytes exceeds the %d byte editor limit", ErrTooLarge, len(content), MaxEditBytes)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	return m.writeAtomic(root, rel, bytes.NewReader(content), MaxEditBytes, nil)
}

// UploadFile stores a streamed upload; body.Check() verifies the declared hash after the bytes were read.
func (m *Manager) UploadFile(id, rel string, body interface {
	io.Reader
	Check() error
}) (int64, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return 0, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	return m.writeAtomic(root, rel, body, MaxFileUpload, body.Check)
}

func (m *Manager) Mkdir(id, rel string) error {
	rel, err := CleanPath(rel)
	if err != nil {
		return err
	}
	if rel == "." {
		return fmt.Errorf("%w: the directory already exists", ErrConflict)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return err
	}
	defer root.Close()
	cur := "."
	for _, part := range strings.Split(rel, "/") {
		if !validName(part) {
			return fmt.Errorf("%w: bad directory name", ErrInvalidPath)
		}
		cur = path.Join(cur, part)
		if st, err := root.Lstat(cur); err == nil {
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

func removeAll(root *os.Root, rel string, depth int) error {
	if depth > 64 {
		return errors.New("directory nesting is too deep")
	}
	st, err := root.Lstat(rel)
	if err != nil {
		return err
	}
	if st.IsDir() {
		d, err := root.Open(rel)
		if err != nil {
			return err
		}
		names, err := d.Readdirnames(-1)
		d.Close()
		if err != nil {
			return err
		}
		for _, n := range names {
			if err := removeAll(root, path.Join(rel, n), depth+1); err != nil {
				return err
			}
		}
	}
	return root.Remove(rel)
}

func (m *Manager) DeleteFile(id, rel string) error {
	rel, err := CleanPath(rel)
	if err != nil {
		return err
	}
	if rel == "." {
		return fmt.Errorf("%w: refusing to delete the server directory itself", ErrInvalidPath)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := wrapFS(removeAll(root, rel, 0)); err != nil {
		return err
	}
	m.trimSoon(id)
	return nil
}

// trimDelay: deletions usually come in bursts (several files or folders in a row), so the trim waits for a quiet moment.
const trimDelay = 30 * time.Second

// trimSoon asks the quota service, shortly after the last deletion, to give the space the deleted files used inside the
// server's disk image back to the host disk. Best effort: the quota service also does this for every disk each hour.
func (m *Manager) trimSoon(id string) {
	t, ok := m.Quota.(interface {
		Trim(ctx context.Context, id string) error
	})
	if !ok {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.trims == nil {
		m.trims = map[string]*time.Timer{}
	}
	if old := m.trims[id]; old != nil {
		old.Stop()
	}
	m.trims[id] = time.AfterFunc(trimDelay, func() {
		m.mu.Lock()
		delete(m.trims, id)
		m.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		if err := t.Trim(ctx, id); err != nil {
			log.Printf("trim %s: %v", id, err)
		}
	})
}

func (m *Manager) RenameFile(id, from, to string) error {
	from, err := CleanPath(from)
	if err != nil {
		return err
	}
	to, err = CleanPath(to)
	if err != nil {
		return err
	}
	if from == "." || to == "." {
		return fmt.Errorf("%w: cannot move the server directory", ErrInvalidPath)
	}
	if to == from {
		return nil
	}
	if strings.HasPrefix(to+"/", from+"/") {
		return fmt.Errorf("%w: cannot move a directory into itself", ErrInvalidPath)
	}
	fdir, fbase := path.Split(from)
	tdir, tbase := path.Split(to)
	if !validName(fbase) || !validName(tbase) {
		return fmt.Errorf("%w: bad name", ErrInvalidPath)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err := root.Lstat(to); err == nil {
		return fmt.Errorf("%w: the destination already exists", ErrConflict)
	}
	if _, err := root.Lstat(from); err != nil {
		return wrapFS(err)
	}
	sd, err := root.Open(path.Clean(fdir))
	if err != nil {
		return wrapFS(err)
	}
	defer sd.Close()
	td, err := root.Open(path.Clean(tdir))
	if err != nil {
		return wrapFS(err)
	}
	defer td.Close()
	return wrapFS(syscall.Renameat(int(sd.Fd()), fbase, int(td.Fd()), tbase))
}

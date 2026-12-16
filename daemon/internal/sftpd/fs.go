package sftpd

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"syscall"

	"github.com/pkg/sftp"
)

// The file side of SFTP: github.com/pkg/sftp parses the protocol and calls the handlers below, which work on an os.Root
// of the server's data folder. os.Root refuses to leave that folder, also through symlinks that the Minecraft process or a
// plugin might create. Symlinks cannot be created or read through SFTP, the read-only flag of an account is checked on
// every change, and housekeeping folders at the top (lost+found of a disk image) are invisible.

const (
	maxHandles    = 128   // open files and folder listings per session
	maxDirEntries = 50000 // a bigger folder is refused rather than listed into memory
	maxPathLen    = 1024
)

// Backend is what the SFTP service needs from the daemon: a confined root of one server, and the ownership of new files.
type Backend interface {
	// OpenRoot opens the data folder of a server. It fails when the server's files must not be touched now (for example
	// while its disk image is not mounted), and the SFTP session is then refused.
	OpenRoot(serverID string) (*os.Root, error)
	// Chown gives a new file or folder to the user the server's container runs as (no-op when not running as root).
	Chown(f *os.File)
	// Reserved hides file-system housekeeping folders at the top of the server folder (lost+found of a quota disk).
	Reserved(serverID, name string) bool
}

var (
	errReadOnly    = errors.New("read-only account")
	errUnsupported = errors.New("unsupported")
	errBadPath     = errors.New("invalid path")
	errTooManyOpen = errors.New("too many open files")
)

// statusError carries the message the client is shown; Unwrap gives pkg/sftp the status code to send with it.
type statusError struct {
	msg  string
	code error
}

func (e *statusError) Error() string { return e.msg }
func (e *statusError) Unwrap() error { return e.code }

// clientError turns any error into one with a fixed, harmless message (no paths of the host, no internals).
func clientError(err error) error {
	if err == nil {
		return nil
	}
	var se *statusError
	if errors.As(err, &se) {
		return se
	}
	code, msg := statusOf(err)
	return &statusError{msg: msg, code: code}
}

func failMsg(msg string) error { return &statusError{msg: msg, code: sftp.ErrSSHFxFailure} }

func statusOf(err error) (error, string) {
	switch {
	case errors.Is(err, io.EOF):
		return io.EOF, "end of file"
	case errors.Is(err, fs.ErrNotExist):
		return sftp.ErrSSHFxNoSuchFile, "no such file or directory"
	case errors.Is(err, errReadOnly):
		return sftp.ErrSSHFxPermissionDenied, "this SFTP account is read-only"
	case errors.Is(err, fs.ErrPermission), errors.Is(err, syscall.EROFS):
		return sftp.ErrSSHFxPermissionDenied, "permission denied"
	case strings.Contains(err.Error(), "escapes from parent") || errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.EXDEV):
		return sftp.ErrSSHFxPermissionDenied, "path leaves the server folder"
	case errors.Is(err, fs.ErrExist):
		return sftp.ErrSSHFxFailure, "already exists"
	case errors.Is(err, syscall.ENOTEMPTY):
		return sftp.ErrSSHFxFailure, "directory is not empty"
	case errors.Is(err, syscall.ENOTDIR):
		return sftp.ErrSSHFxFailure, "not a directory"
	case errors.Is(err, syscall.EISDIR):
		return sftp.ErrSSHFxFailure, "is a directory"
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return sftp.ErrSSHFxFailure, "no space left (the server's disk limit is reached)"
	case errors.Is(err, errUnsupported), errors.Is(err, sftp.ErrSSHFxOpUnsupported):
		return sftp.ErrSSHFxOpUnsupported, "operation not supported"
	case errors.Is(err, errBadPath):
		return sftp.ErrSSHFxFailure, "invalid path"
	case errors.Is(err, errTooManyOpen):
		return sftp.ErrSSHFxFailure, "too many open files"
	}
	return sftp.ErrSSHFxFailure, "operation failed"
}

// fileSystem is one SFTP session's view of one server folder. pkg/sftp calls it from several goroutines.
type fileSystem struct {
	root     *os.Root
	be       Backend
	serverID string
	readOnly bool

	mu   sync.Mutex
	open int
}

func (f *fileSystem) handlers() sftp.Handlers {
	return sftp.Handlers{FileGet: f, FilePut: f, FileCmd: f, FileList: f}
}

// rel turns a request path (already cleaned to an absolute one by pkg/sftp) into a root-relative one ("." is the
// server folder). Housekeeping folders do not exist as far as the client can tell.
func (f *fileSystem) rel(p string) (string, error) {
	if len(p) > maxPathLen || strings.ContainsRune(p, 0) || strings.ContainsRune(p, '\\') {
		return "", errBadPath
	}
	r := strings.TrimPrefix(path.Clean("/"+p), "/")
	if r == "" {
		return ".", nil
	}
	top, _, _ := strings.Cut(r, "/")
	if f.be.Reserved(f.serverID, top) {
		return "", fs.ErrNotExist
	}
	return r, nil
}

func validBase(n string) bool {
	return n != "" && n != "." && n != ".." && !strings.ContainsAny(n, "/\x00") && len(n) <= 255
}

// take reserves one of the session's handles; the returned function gives it back.
func (f *fileSystem) take() (func(), error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.open >= maxHandles {
		return nil, errTooManyOpen
	}
	f.open++
	var once sync.Once
	return func() {
		once.Do(func() {
			f.mu.Lock()
			f.open--
			f.mu.Unlock()
		})
	}, nil
}

// ── files ──

// file is an open regular file. Reads and writes go to exact offsets (pread/pwrite), except in append mode.
type file struct {
	f       *os.File
	append  bool
	write   bool
	mu      sync.Mutex
	release func()
}

func (h *file) ReadAt(b []byte, off int64) (int, error) {
	if off < 0 || off > 1<<62 {
		return 0, io.EOF
	}
	n, err := h.f.ReadAt(b, off)
	if err != nil && !errors.Is(err, io.EOF) {
		return n, clientError(err)
	}
	return n, err
}

func (h *file) WriteAt(b []byte, off int64) (int, error) {
	if !h.write {
		return 0, clientError(errReadOnly)
	}
	var n int
	var err error
	if h.append {
		h.mu.Lock()
		n, err = h.f.Write(b)
		h.mu.Unlock()
	} else if off < 0 || off > 1<<62 {
		err = syscall.EFBIG
	} else {
		n, err = h.f.WriteAt(b, off)
	}
	return n, clientError(err)
}

func (h *file) Close() error {
	defer h.release()
	return clientError(h.f.Close())
}

func (f *fileSystem) Fileread(r *sftp.Request) (io.ReaderAt, error) {
	h, err := f.openFile(r, false)
	if err != nil {
		return nil, err
	}
	return h, nil
}

func (f *fileSystem) Filewrite(r *sftp.Request) (io.WriterAt, error) {
	h, err := f.openFile(r, true)
	if err != nil {
		return nil, err
	}
	return h, nil
}

// OpenFile serves opens for reading and writing at once.
func (f *fileSystem) OpenFile(r *sftp.Request) (sftp.WriterAtReaderAt, error) {
	h, err := f.openFile(r, true)
	if err != nil {
		return nil, err
	}
	return h, nil
}

func (f *fileSystem) openFile(r *sftp.Request, write bool) (*file, error) {
	rel, err := f.rel(r.Filepath)
	if err != nil {
		return nil, clientError(err)
	}
	pf := r.Pflags()
	if write && f.readOnly {
		return nil, clientError(errReadOnly)
	}
	if rel == "." || !validBase(path.Base(rel)) {
		return nil, failMsg("invalid open request")
	}
	flag := syscall.O_NONBLOCK // a FIFO in the folder must never hold the connection
	switch {
	case pf.Read && write:
		flag |= os.O_RDWR
	case write:
		flag |= os.O_WRONLY
	default:
		flag |= os.O_RDONLY
	}
	if write {
		if pf.Append {
			flag |= os.O_APPEND
		}
		if pf.Creat {
			flag |= os.O_CREATE
		}
		if pf.Trunc {
			flag |= os.O_TRUNC
		}
		if pf.Excl {
			flag |= os.O_EXCL
		}
	}
	st, serr := f.root.Lstat(rel)
	created := serr != nil && write && pf.Creat
	if serr == nil && !st.Mode().IsRegular() && st.Mode()&fs.ModeSymlink == 0 {
		if st.IsDir() {
			return nil, failMsg("is a directory")
		}
		return nil, failMsg("not a regular file")
	}
	release, err := f.take()
	if err != nil {
		return nil, clientError(err)
	}
	of, err := f.root.OpenFile(rel, flag, 0o644)
	if err != nil {
		release()
		return nil, clientError(err)
	}
	// A symlink (made by the game, not through SFTP) may lead to something that is not a plain file: check what was opened.
	if fi, err := of.Stat(); err != nil || !fi.Mode().IsRegular() {
		of.Close()
		release()
		return nil, failMsg("not a regular file")
	}
	if created {
		f.be.Chown(of)
	}
	return &file{f: of, append: write && pf.Append, write: write, release: release}, nil
}

// ── commands ──

func (f *fileSystem) Filecmd(r *sftp.Request) error {
	switch r.Method {
	case "Setstat":
		return clientError(f.setstat(r))
	case "Rename":
		return clientError(f.rename(r.Filepath, r.Target, false))
	case "Rmdir":
		return clientError(f.remove(r.Filepath, true))
	case "Remove":
		return clientError(f.remove(r.Filepath, false))
	case "Mkdir":
		return clientError(f.mkdir(r.Filepath))
	case "Symlink", "Link":
		return &statusError{msg: "links are not supported", code: sftp.ErrSSHFxOpUnsupported}
	}
	return clientError(errUnsupported)
}

// PosixRename is posix-rename@openssh.com: a rename that replaces an existing destination.
func (f *fileSystem) PosixRename(r *sftp.Request) error {
	return clientError(f.rename(r.Filepath, r.Target, true))
}

func (f *fileSystem) setstat(r *sftp.Request) error {
	rel, err := f.rel(r.Filepath)
	if err != nil {
		return err
	}
	if f.readOnly {
		return errReadOnly
	}
	af, a := r.AttrFlags(), r.Attributes()
	flag := syscall.O_NONBLOCK | os.O_RDONLY
	if af.Size {
		flag = syscall.O_NONBLOCK | os.O_WRONLY
	}
	of, err := f.root.OpenFile(rel, flag, 0)
	if err != nil {
		return err
	}
	defer of.Close()
	if af.Size {
		if st, err := of.Stat(); err != nil || !st.Mode().IsRegular() {
			return failMsg("not a regular file")
		}
		if a.Size > 1<<62 {
			return syscall.EFBIG
		}
		if err := of.Truncate(int64(a.Size)); err != nil {
			return err
		}
	}
	// Ownership is deliberately not changeable.
	if af.Permissions {
		if err := of.Chmod(fs.FileMode(a.Mode & 0o777)); err != nil {
			return err
		}
	}
	if af.Acmodtime {
		// /proc/self/fd/N names the already opened (and so already confined) file, which keeps the time change inside the root.
		p := fmt.Sprintf("/proc/self/fd/%d", of.Fd())
		at := syscall.NsecToTimeval(int64(a.Atime) * 1e9)
		mt := syscall.NsecToTimeval(int64(a.Mtime) * 1e9)
		if err := syscall.Utimes(p, []syscall.Timeval{at, mt}); err != nil {
			return err
		}
	}
	return nil
}

func (f *fileSystem) remove(p string, dir bool) error {
	rel, err := f.rel(p)
	if err != nil {
		return err
	}
	if f.readOnly {
		return errReadOnly
	}
	if rel == "." {
		return &statusError{msg: "the server folder itself cannot be removed", code: sftp.ErrSSHFxPermissionDenied}
	}
	fi, err := f.root.Lstat(rel)
	if err != nil {
		return err
	}
	if dir != fi.IsDir() {
		if dir {
			return failMsg("not a directory")
		}
		return failMsg("is a directory (use rmdir)")
	}
	return f.root.Remove(rel)
}

func (f *fileSystem) mkdir(p string) error {
	rel, err := f.rel(p)
	if err != nil {
		return err
	}
	if f.readOnly {
		return errReadOnly
	}
	if rel == "." || !validBase(path.Base(rel)) {
		return failMsg("invalid folder name")
	}
	if err := f.root.Mkdir(rel, 0o750); err != nil {
		return err
	}
	if d, err := f.root.Open(rel); err == nil {
		f.be.Chown(d)
		d.Close()
	}
	return nil
}

func (f *fileSystem) rename(fromP, toP string, overwrite bool) error {
	from, err := f.rel(fromP)
	if err != nil {
		return err
	}
	to, err := f.rel(toP)
	if err != nil {
		return err
	}
	if f.readOnly {
		return errReadOnly
	}
	if from == "." || to == "." {
		return &statusError{msg: "the server folder itself cannot be moved", code: sftp.ErrSSHFxPermissionDenied}
	}
	if from == to {
		return nil
	}
	if strings.HasPrefix(to+"/", from+"/") {
		return failMsg("cannot move a folder into itself")
	}
	if !validBase(path.Base(from)) || !validBase(path.Base(to)) {
		return failMsg("invalid name")
	}
	if _, err := f.root.Lstat(from); err != nil {
		return err
	}
	if _, err := f.root.Lstat(to); err == nil && !overwrite {
		return failMsg("the destination already exists")
	}
	// os.Root.Rename resolves both names inside the root and never follows a symlink in the last element.
	return f.root.Rename(from, to)
}

// ── listings and stat ──

// listing is a folder read once when it is opened, then handed out in batches.
type listing struct {
	f       *fileSystem
	rel     string
	mu      sync.Mutex
	names   []string
	release func()
}

func (l *listing) ListAt(out []os.FileInfo, _ int64) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for len(l.names) > 0 && n < len(out) {
		name := l.names[0]
		l.names = l.names[1:]
		fi, err := l.f.root.Lstat(path.Join(l.rel, name))
		if err != nil {
			continue // vanished since the folder was read
		}
		out[n] = fi
		n++
	}
	if len(l.names) == 0 {
		return n, io.EOF
	}
	return n, nil
}

func (l *listing) Close() error {
	l.release()
	return nil
}

// one is the answer to a stat request.
type one struct{ fi os.FileInfo }

func (o one) ListAt(out []os.FileInfo, off int64) (int, error) {
	if off > 0 || len(out) == 0 {
		return 0, io.EOF
	}
	out[0] = o.fi
	return 1, io.EOF
}

func (f *fileSystem) Filelist(r *sftp.Request) (sftp.ListerAt, error) {
	rel, err := f.rel(r.Filepath)
	if err != nil {
		return nil, clientError(err)
	}
	switch r.Method {
	case "List":
		l, err := f.list(rel)
		if err != nil {
			return nil, clientError(err)
		}
		return l, nil
	case "Stat":
		fi, err := f.root.Stat(rel)
		if err != nil {
			return nil, clientError(err)
		}
		return one{fi}, nil
	}
	return nil, clientError(errUnsupported)
}

func (f *fileSystem) Lstat(r *sftp.Request) (sftp.ListerAt, error) {
	rel, err := f.rel(r.Filepath)
	if err != nil {
		return nil, clientError(err)
	}
	fi, err := f.root.Lstat(rel)
	if err != nil {
		return nil, clientError(err)
	}
	return one{fi}, nil
}

// Readlink is refused: where a link points is none of the client's business (it may point outside the folder).
func (f *fileSystem) Readlink(string) (string, error) {
	return "", &statusError{msg: "symbolic links are not supported", code: sftp.ErrSSHFxOpUnsupported}
}

// RealPath: SFTP paths are relative to the server folder, which the client sees as "/". A relative path is taken from
// there too.
func (f *fileSystem) RealPath(p string) (string, error) {
	if len(p) > maxPathLen || strings.ContainsRune(p, 0) {
		return "", clientError(errBadPath)
	}
	return path.Clean("/" + p), nil
}

func (f *fileSystem) list(rel string) (*listing, error) {
	d, err := f.root.Open(rel)
	if err != nil {
		return nil, err
	}
	defer d.Close()
	if st, err := d.Stat(); err != nil || !st.IsDir() {
		return nil, failMsg("not a directory")
	}
	names, err := d.Readdirnames(maxDirEntries + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if len(names) > maxDirEntries {
		return nil, failMsg("the folder has too many entries")
	}
	if rel == "." {
		kept := names[:0]
		for _, n := range names {
			if !f.be.Reserved(f.serverID, n) {
				kept = append(kept, n)
			}
		}
		names = kept
	}
	sort.Strings(names)
	release, err := f.take()
	if err != nil {
		return nil, err
	}
	return &listing{f: f, rel: rel, names: names, release: release}, nil
}

// Interfaces pkg/sftp looks for.
var (
	_ sftp.OpenFileWriter       = (*fileSystem)(nil)
	_ sftp.PosixRenameFileCmder = (*fileSystem)(nil)
	_ sftp.LstatFileLister      = (*fileSystem)(nil)
	_ sftp.RealPathFileLister   = (*fileSystem)(nil)
	_ sftp.ReadlinkFileLister   = (*fileSystem)(nil)
)

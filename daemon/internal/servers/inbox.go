package servers

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"strings"
	"syscall"

	"github.com/xii69/enderite/daemon/internal/quota"
)

// The import inbox: a folder on the node (Root/import) where an administrator drops existing server folders, for
// example with "sudo cp -a /home/me/survival /var/lib/enderite/import/survival". The daemon is unprivileged and
// sandboxed, so it cannot read arbitrary paths; it only ever reads inside the inbox, and always through os.Root.
// Importing copies, so the original stays untouched; deleting the inbox copy is a separate step.

const (
	maxInboxEntries = 2_000_000
	maxPropsRead    = 64 << 10
	maxUnreadable   = 20
)

// InboxDir is where import folders are placed.
func (m *Manager) InboxDir() string { return path.Join(m.Root, "import") }

// InboxEntry is one folder that can be imported.
type InboxEntry struct {
	Name string `json:"name"`
}

// InboxInfo describes a folder in the inbox before it is imported.
type InboxInfo struct {
	Name        string   `json:"name"`
	Files       int      `json:"files"`
	Dirs        int      `json:"dirs"`
	Bytes       int64    `json:"bytes"`
	Skipped     int      `json:"skipped"`    // symlinks and special files, which are never copied
	Unreadable  int      `json:"unreadable"` // entries the daemon may not read (usually owned by root with mode 600)
	Truncated   bool     `json:"truncated"`  // the folder has more entries than are counted
	Jars        []string `json:"jars"`       // .jar files in the top folder
	Properties  bool     `json:"properties"` // server.properties exists
	ServerPort  string   `json:"serverPort,omitempty"`
	ServerIP    string   `json:"serverIp,omitempty"`
	Worlds      []string `json:"worlds"` // top-level folders that hold level.dat
	InboxFolder string   `json:"inboxFolder"`
}

// ImportResult is what an import did.
type ImportResult struct {
	Files           int      `json:"files"`
	Dirs            int      `json:"dirs"`
	Bytes           int64    `json:"bytes"`
	Skipped         int      `json:"skipped"`
	Unreadable      []string `json:"unreadable"` // first few paths that could not be read
	UnreadableCount int      `json:"unreadableCount"`
}

func (m *Manager) openInbox(name string) (*os.Root, error) {
	if !validName(name) || strings.HasPrefix(name, ".") {
		return nil, fmt.Errorf("%w: invalid inbox folder name", ErrInvalidPath)
	}
	ir, err := os.OpenRoot(m.InboxDir())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("%w: the import folder %s has no %q in it", ErrNotFound, m.InboxDir(), name)
		}
		return nil, wrapFS(err)
	}
	defer ir.Close()
	st, err := ir.Lstat(name)
	if err != nil {
		return nil, fmt.Errorf("%w: the import folder %s has no %q in it", ErrNotFound, m.InboxDir(), name)
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("%w: %s is not a folder", ErrInvalidPath, name)
	}
	r, err := ir.OpenRoot(name)
	if err != nil {
		return nil, wrapFS(err)
	}
	return r, nil
}

// ListInbox returns the folders in the inbox. A missing inbox is an empty list.
func (m *Manager) ListInbox() ([]InboxEntry, error) {
	list, err := os.ReadDir(m.InboxDir())
	out := []InboxEntry{}
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return out, nil
		}
		return nil, err
	}
	for _, e := range list {
		if e.IsDir() && validName(e.Name()) && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, InboxEntry{Name: e.Name()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// walkInbox visits every entry below rel (not rel itself). visit gets the path and its Lstat result;
// unreadable directories are reported through onDenied and skipped.
func walkInbox(root *os.Root, rel string, depth int, count *int, visit func(rel string, st fs.FileInfo) error, onDenied func(rel string)) error {
	if depth > maxDepth {
		return errors.New("directory nesting is too deep")
	}
	d, err := root.Open(rel)
	if err != nil {
		if errors.Is(err, fs.ErrPermission) {
			onDenied(rel)
			return nil
		}
		return wrapFS(err)
	}
	names, err := d.Readdirnames(-1)
	d.Close()
	if err != nil {
		if errors.Is(err, fs.ErrPermission) {
			onDenied(rel)
			return nil
		}
		return err
	}
	sort.Strings(names)
	for _, n := range names {
		if !validName(n) {
			continue
		}
		p := path.Join(rel, n)
		if *count++; *count > maxInboxEntries {
			return fmt.Errorf("%w: more than %d files and folders", ErrTooLarge, maxInboxEntries)
		}
		st, err := root.Lstat(p)
		if err != nil {
			if errors.Is(err, fs.ErrPermission) {
				onDenied(p)
				continue
			}
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return wrapFS(err)
		}
		if err := visit(p, st); err != nil {
			return err
		}
		if st.IsDir() {
			if err := walkInbox(root, p, depth+1, count, visit, onDenied); err != nil {
				return err
			}
		}
	}
	return nil
}

// InspectInbox counts a folder and looks for the things the panel tells the user about.
func (m *Manager) InspectInbox(name string) (InboxInfo, error) {
	info := InboxInfo{Name: name, Jars: []string{}, Worlds: []string{}, InboxFolder: path.Join(m.InboxDir(), name)}
	root, err := m.openInbox(name)
	if err != nil {
		return info, err
	}
	defer root.Close()
	count := 0
	err = walkInbox(root, ".", 0, &count, func(rel string, st fs.FileInfo) error {
		top := !strings.Contains(rel, "/")
		switch {
		case st.IsDir():
			info.Dirs++
		case st.Mode().IsRegular():
			info.Files++
			info.Bytes += st.Size()
			if top && strings.HasSuffix(strings.ToLower(rel), ".jar") && len(info.Jars) < 10 {
				info.Jars = append(info.Jars, rel)
			}
			if strings.HasSuffix(rel, "/level.dat") && strings.Count(rel, "/") == 1 {
				info.Worlds = append(info.Worlds, path.Dir(rel))
			}
			if rel == "server.properties" {
				info.Properties = true
				if f, err := root.Open(rel); err == nil {
					b, _ := io.ReadAll(io.LimitReader(f, maxPropsRead))
					f.Close()
					for _, line := range strings.Split(string(b), "\n") {
						k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
						switch {
						case !ok:
						case k == "server-port":
							info.ServerPort = strings.TrimSpace(v)
						case k == "server-ip":
							info.ServerIP = strings.TrimSpace(v)
						}
					}
				}
			}
		default:
			info.Skipped++
		}
		return nil
	}, func(string) { info.Unreadable++ })
	if errors.Is(err, ErrTooLarge) {
		info.Truncated = true
		err = nil
	}
	sort.Strings(info.Jars)
	sort.Strings(info.Worlds)
	return info, err
}

// ImportInbox copies an inbox folder over the server's files. Existing files are replaced, so it is safe to run again.
// Files the daemon cannot read are listed in the result and the rest still import.
func (m *Manager) ImportInbox(id, name string, p progressFn) (ImportResult, error) {
	res := ImportResult{Unreadable: []string{}}
	src, err := m.openInbox(name)
	if err != nil {
		return res, err
	}
	defer src.Close()
	dst, err := m.openRoot(id)
	if err != nil {
		return res, err
	}
	defer dst.Close()
	denied := func(rel string) {
		res.UnreadableCount++
		if len(res.Unreadable) < maxUnreadable {
			res.Unreadable = append(res.Unreadable, rel)
		}
	}
	reserved := func(rel string) bool { return quota.Reserved(m.Dir(id), strings.SplitN(rel, "/", 2)[0]) }
	var total int64
	count := 0
	if err := walkInbox(src, ".", 0, &count, func(rel string, st fs.FileInfo) error {
		if st.Mode().IsRegular() && !reserved(rel) {
			total += st.Size()
		}
		return nil
	}, func(string) {}); err != nil {
		return res, err
	}
	var done int64
	count = 0
	err = walkInbox(src, ".", 0, &count, func(rel string, st fs.FileInfo) error {
		if reserved(rel) {
			return nil
		}
		switch {
		case st.IsDir():
			if ex, err := dst.Lstat(rel); err == nil {
				if !ex.IsDir() {
					return fmt.Errorf("%w: %s is a file here but a folder in the import", ErrConflict, rel)
				}
				res.Dirs++
				return nil
			}
			if err := dst.Mkdir(rel, 0o700|st.Mode().Perm()); err != nil {
				return wrapFS(err)
			}
			if d, err := dst.Open(rel); err == nil {
				m.chown(d)
				d.Close()
			}
			res.Dirs++
		case st.Mode().IsRegular():
			if ex, err := dst.Lstat(rel); err == nil && !ex.Mode().IsRegular() {
				return fmt.Errorf("%w: %s exists here and is not a regular file", ErrConflict, rel)
			}
			in, err := src.Open(rel)
			if err != nil {
				if errors.Is(err, fs.ErrPermission) {
					denied(rel)
					return nil
				}
				return wrapFS(err)
			}
			defer in.Close()
			tmp := path.Join(path.Dir(rel), tmpName())
			// owner can always read and write, group/other bits are kept, setuid/setgid/sticky are dropped
			out, err := dst.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600|st.Mode().Perm())
			if err != nil {
				return wrapFS(err)
			}
			n, err := io.Copy(out, in)
			if err == nil {
				m.chown(out)
				err = out.Close()
			} else {
				out.Close()
			}
			if err != nil {
				_ = dst.Remove(tmp)
				if errors.Is(err, syscall.ENOSPC) {
					return fmt.Errorf("%w: the server's disk is full", ErrDiskFull)
				}
				if errors.Is(err, fs.ErrPermission) {
					denied(rel)
					return nil
				}
				return err
			}
			if err := renameInRoot(dst, tmp, rel); err != nil {
				_ = dst.Remove(tmp)
				return err
			}
			res.Files++
			res.Bytes += n
			addProgress(p, &done, total, n)
		default:
			res.Skipped++
		}
		return nil
	}, denied)
	return res, err
}

// DeleteInbox removes a folder from the inbox.
func (m *Manager) DeleteInbox(name string) error {
	chk, err := m.openInbox(name)
	if err != nil {
		return err
	}
	chk.Close()
	ir, err := os.OpenRoot(m.InboxDir())
	if err != nil {
		return wrapFS(err)
	}
	defer ir.Close()
	if err := removeAll(ir, name, 0); err != nil {
		if errors.Is(err, fs.ErrPermission) {
			return fmt.Errorf("%w: Enderite is not allowed to delete some of these files (they belong to another user). Run: sudo rm -rf %s", ErrInvalidPath, path.Join(m.InboxDir(), name))
		}
		return wrapFS(err)
	}
	return nil
}

package servers

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// A server directory is writable by the game process, so a plugin can leave a symlink at any name the daemon is
// about to write (server.properties, eula.txt, a jar, a ".part" file, even plugins/ itself). The daemon may run as
// root, so every write the daemon makes on its own initiative goes through an os.Root bound to the directory: a link
// that leaves the directory is refused instead of followed. os.Root has no Rename in the supported Go versions, so
// renames use renameat on the root's own directory handle (the same approach as files.go).

// confinedDir is one directory opened as an os.Root plus a handle on the same directory for renameat.
type confinedDir struct {
	root *os.Root
	fd   *os.File
}

func openConfined(dir string) (*confinedDir, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	fd, err := root.Open(".")
	if err != nil {
		root.Close()
		return nil, err
	}
	return &confinedDir{root: root, fd: fd}, nil
}

func (c *confinedDir) Close() {
	c.fd.Close()
	c.root.Close()
}

// create opens a file directly inside the directory for writing. A link at that name that points outside is refused,
// and O_NONBLOCK keeps a planted named pipe from hanging the daemon.
func (c *confinedDir) create(name string, perm os.FileMode) (*os.File, error) {
	return c.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NONBLOCK, perm)
}

// rename moves one entry to another name in the same directory (replacing it). The final component is never followed.
func (c *confinedDir) rename(from, to string) error {
	return syscall.Renameat(int(c.fd.Fd()), from, int(c.fd.Fd()), to)
}

// exists reports whether something (a link counts) is at name.
func (c *confinedDir) exists(name string) bool {
	_, err := c.root.Lstat(name)
	return err == nil
}

// ensureSubdir creates dir/name when missing and returns its path, refusing to continue when a link or file is in the way.
func ensureSubdir(dir, name string) (string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := root.Mkdir(name, 0o750); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	st, err := root.Lstat(name)
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
		return "", fmt.Errorf("%s in the server directory is not a plain folder (a link or file is in the way); remove it and try again", name)
	}
	return filepath.Join(dir, name), nil
}

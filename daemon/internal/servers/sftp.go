package servers

import (
	"os"

	"github.com/xii69/enderite/daemon/internal/quota"
)

// SFTPBackend gives the SFTP service (package sftpd) the same confined view of a server's folder that the file
// manager has: an os.Root that cannot be left, files owned by the container user, housekeeping folders hidden.
type SFTPBackend struct{ M *Manager }

func (b SFTPBackend) OpenRoot(id string) (*os.Root, error) { return b.M.openRoot(id) }
func (b SFTPBackend) Chown(f *os.File)                     { b.M.chown(f) }
func (b SFTPBackend) Reserved(id, name string) bool {
	return ValidID(id) && quota.Reserved(b.M.Dir(id), name)
}

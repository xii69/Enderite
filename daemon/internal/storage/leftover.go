package storage

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
)

var uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// ErrStillThere is returned when the server folder still exists: the backups of a server that is still on the node are
// not leftovers, whatever the panel believes. Remove the server folder first (DELETE /v1/servers/{id}?purge=1).
var ErrStillThere = errors.New("the server folder still exists on this node")

// RemoveBackupsOf deletes <root>/backups/<id> with everything in it and reports the bytes it freed. The id must be a
// lower case UUID; the folder must be a real directory (never a link); the server folder must be gone. Missing is not
// an error (the result is the same). The panel decides whether the id is a leftover; this only keeps a wrong call from
// reaching anything else.
func RemoveBackupsOf(root, id string) (int64, error) {
	if !uuidRe.MatchString(id) {
		return 0, fmt.Errorf("invalid server id")
	}
	if _, err := os.Lstat(filepath.Join(root, "servers", id)); err == nil {
		return 0, ErrStillThere
	} else if !errors.Is(err, os.ErrNotExist) {
		return 0, err
	}
	dir := filepath.Join(root, "backups", id)
	fi, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if !fi.IsDir() {
		return 0, fmt.Errorf("%s is not a folder; remove it by hand", dir)
	}
	// Count what the folder occupies (allocated blocks, hard links once) before it goes, with the same rules as the scan.
	var freed int64
	seen := map[[2]uint64]bool{}
	_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		info, e := d.Info()
		if e != nil {
			return nil
		}
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			if !info.IsDir() && st.Nlink > 1 {
				k := [2]uint64{uint64(st.Dev), st.Ino}
				if seen[k] {
					return nil
				}
				seen[k] = true
			}
			freed += st.Blocks * 512
		}
		return nil
	})
	if err := os.RemoveAll(dir); err != nil {
		return 0, err
	}
	return freed, nil
}

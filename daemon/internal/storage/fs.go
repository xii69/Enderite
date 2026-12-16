// Package storage measures where the disk space on a node goes: the filesystems, Enderite's own data (servers,
// backups, quota images, runtimes), Docker, and a bounded read-only look at the rest of the machine.
//
// Everything here only reads. Sizes are what the files really occupy (allocated blocks, so sparse images count
// for what they hold on disk) and a file with several hard links counts once. The daemon is not root, so folders it
// may not open are reported as unreadable instead of guessed.
package storage

import (
	"bufio"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// Filesystem is one real disk filesystem (not a pseudo one) with its capacity.
type Filesystem struct {
	Mount       string `json:"mount"`
	Device      string `json:"device"`
	Type        string `json:"type"`
	TotalBytes  uint64 `json:"totalBytes"`
	UsedBytes   uint64 `json:"usedBytes"`
	FreeBytes   uint64 `json:"freeBytes"` // available to ordinary users (excludes the root reserve)
	InodesTotal uint64 `json:"inodesTotal"`
	InodesUsed  uint64 `json:"inodesUsed"`
	HoldsData   bool   `json:"holdsData"` // Enderite's data directory lives on it
}

var diskTypes = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true, "f2fs": true, "jfs": true,
	"reiserfs": true, "vfat": true, "exfat": true, "ntfs": true, "ntfs3": true, "fuseblk": true,
}

type mountEntry struct{ Device, Mount, Type string }

// parseMounts reads /proc/self/mounts lines ("dev mountpoint type options 0 0", spaces escaped as \040).
func parseMounts(r io.Reader) []mountEntry {
	var out []mountEntry
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 3 {
			continue
		}
		out = append(out, mountEntry{Device: unescapeMount(f[0]), Mount: unescapeMount(f[1]), Type: f[2]})
	}
	return out
}

func unescapeMount(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+4 <= len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// Filesystems lists the real disk filesystems. The per-server quota mounts under dataRoot/servers are left out (each
// would repeat the same few images); their images are counted with the data directory instead.
func Filesystems(dataRoot string) []Filesystem {
	f, err := os.Open("/proc/self/mounts")
	if err != nil {
		return nil
	}
	defer f.Close()
	return filesystemsFrom(parseMounts(f), dataRoot)
}

func filesystemsFrom(ms []mountEntry, dataRoot string) []Filesystem {
	servers := filepath.Join(dataRoot, "servers") + string(filepath.Separator)
	seen := map[[2]int32]bool{}
	var out []Filesystem
	var dataDev uint64
	if st, err := os.Stat(dataRoot); err == nil {
		if s, ok := st.Sys().(*syscall.Stat_t); ok {
			dataDev = uint64(s.Dev)
		}
	}
	for _, m := range ms {
		if !diskTypes[m.Type] || strings.HasPrefix(m.Mount+string(filepath.Separator), servers) {
			continue
		}
		var sf syscall.Statfs_t
		if syscall.Statfs(m.Mount, &sf) != nil || sf.Blocks == 0 {
			continue
		}
		key := [2]int32{sf.Fsid.X__val[0], sf.Fsid.X__val[1]}
		if seen[key] {
			continue // a second mount of the same filesystem (bind mount, btrfs subvolume)
		}
		seen[key] = true
		bs := uint64(sf.Bsize)
		fs := Filesystem{
			Mount: m.Mount, Device: m.Device, Type: m.Type,
			TotalBytes: sf.Blocks * bs, UsedBytes: (sf.Blocks - sf.Bfree) * bs, FreeBytes: sf.Bavail * bs,
			InodesTotal: sf.Files, InodesUsed: sf.Files - sf.Ffree,
		}
		if st, err := os.Stat(m.Mount); err == nil && dataDev != 0 {
			if s, ok := st.Sys().(*syscall.Stat_t); ok && uint64(s.Dev) == dataDev {
				fs.HoldsData = true
			}
		}
		out = append(out, fs)
	}
	return out
}

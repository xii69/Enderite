// Package quota gives every server a hard disk limit: its data directory is the mount point of a sparse ext4 image
// file whose size is the limit, so a write beyond it fails with ENOSPC no matter who writes (the Minecraft process,
// a plugin, an upload). Mounting needs root, so the work is done by `enderite-daemon quotad`, a small root service
// that the unprivileged daemon reaches through a unix socket (the daemon's own unit forbids privilege escalation and
// has a private mount namespace, so it could not mount anything visible to Docker itself).
package quota

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Quotaer is what the daemon needs from the quota service.
type Quotaer interface {
	// Ensure makes <root>/servers/<id> a mounted filesystem sized for mb MiB of data (creating, migrating existing
	// files into, growing or shrinking the image as needed). It is idempotent and also re-mounts after a reboot.
	Ensure(ctx context.Context, id string, mb int64) error
	// Retire unmounts the server's filesystem and sets its image aside, ready for a directory swap (restore).
	Retire(ctx context.Context, id string) error
	// RestoreDone finishes a restore: on success the retired image is deleted, on failure it is put back.
	RestoreDone(ctx context.Context, id string, ok bool) error
	// Destroy unmounts and deletes the server's image.
	Destroy(ctx context.Context, id string) error
}

// Error codes returned to the daemon.
const (
	CodeTooSmall = "too_small" // existing data does not fit in the requested size
	CodeBusy     = "busy"      // the filesystem is in use (server running)
	CodeConflict = "conflict"
	CodeBad      = "bad_request"
)

type Error struct{ Code, Msg string }

func (e *Error) Error() string { return e.Msg }

var idRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

const (
	mib      = int64(1) << 20
	minMB    = 128
	maxMB    = 4 << 20 // 4 TiB
	overhead = 32 * mib
)

// ImageBytes is the image size for a limit of mb MiB of server data: the ext4 metadata (inode tables, journal) takes
// a few percent, and the limit is meant for files, so it is added on top.
func ImageBytes(mb int64) int64 { return (mb*mib*105)/100 + overhead }

// Ops does the privileged work. Run is replaceable in tests; the zero value uses the real commands.
type Ops struct {
	Root     string // dataRoot
	UID, GID int    // owner of the server directories (the user containers run as)
	Run      func(ctx context.Context, name string, args ...string) ([]byte, error)
}

func (o *Ops) run(ctx context.Context, name string, args ...string) ([]byte, error) {
	if o.Run != nil {
		return o.Run(ctx, name, args...)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return out, fmt.Errorf("%s: %w: %s", name, err, strings.TrimSpace(string(out)))
	}
	return out, nil
}

func (o *Ops) dir(id string) string    { return filepath.Join(o.Root, "servers", id) }
func (o *Ops) img(id string) string    { return filepath.Join(o.Root, "quota", id+".img") }
func (o *Ops) oldImg(id string) string { return o.img(id) + ".old" }

func checkID(id string) error {
	if !idRe.MatchString(id) {
		return &Error{CodeBad, "invalid server id"}
	}
	return nil
}

// Reserved reports whether rel (a path inside the server folder dir) is a file system housekeeping folder that users
// must not see or back up: the lost+found that mkfs.ext4 puts at the top of every server disk image (root-owned, 0700).
func Reserved(dir, rel string) bool {
	return rel == "lost+found" && Mounted(dir)
}

// Detached reports whether the server folder dir (<dataRoot>/servers/<id>) has a disk image that is not attached to it.
// The folder then shows an empty (or stale) directory instead of the server's files: anything that reads it would see
// nothing, and anything that writes into it would leave loose files next to the image (which later stops the server
// from starting). Callers refuse such operations until the disk is mounted again (server start or daemon restart).
// The test is what this process sees (mount table, then device numbers), because that is the folder it would act on.
func Detached(dir string) bool {
	dir = filepath.Clean(dir)
	img := filepath.Join(filepath.Dir(filepath.Dir(dir)), "quota", filepath.Base(dir)+".img")
	if st, err := os.Stat(img); err != nil || !st.Mode().IsRegular() {
		return false
	}
	return !attached(dir)
}

// attached reports whether dir is a mount point, by the mount table or, failing that, by its device differing from
// its parent's (a mount the mount table of this process does not list still shows up that way).
func attached(dir string) bool {
	if Mounted(dir) {
		return true
	}
	var a, b syscall.Stat_t
	if syscall.Stat(dir, &a) != nil || syscall.Stat(filepath.Dir(dir), &b) != nil {
		return false
	}
	return a.Dev != b.Dev
}

// Mounted reports whether dir is a mount point (read from /proc/self/mountinfo).
func Mounted(dir string) bool {
	_, ok := mountSource(dir)
	return ok
}

func mountSource(dir string) (string, bool) {
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return "", false
	}
	defer f.Close()
	dir = filepath.Clean(dir)
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<16), 1<<20)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 10 {
			continue
		}
		if unescape(fields[4]) != dir {
			continue
		}
		// the source comes after the "-" separator: "- fstype source options"
		for i, x := range fields {
			if x == "-" && i+2 < len(fields) {
				return fields[i+2], true
			}
		}
		return "", true
	}
	return "", false
}

func unescape(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) {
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

func dirEmpty(dir string) bool {
	es, err := os.ReadDir(dir)
	return err == nil && len(es) == 0
}

func treeBytes(dir string) int64 {
	var n int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if i, e := d.Info(); e == nil {
				n += i.Size()
			}
		}
		return nil
	})
	return n
}

func (o *Ops) chown(dir string) {
	_ = os.Chown(dir, o.UID, o.GID)
	_ = os.Chmod(dir, 0o750)
}

// fsckOK treats exit status 0 (clean) and 1 (errors corrected) as success.
func fsckOK(err error) bool {
	var ee *exec.ExitError
	return err == nil || (errors.As(err, &ee) && ee.ExitCode() == 1)
}

func (o *Ops) mount(ctx context.Context, img, dir string) error {
	if _, err := o.run(ctx, "e2fsck", "-p", img); !fsckOK(err) {
		return fmt.Errorf("filesystem check failed: %w", err)
	}
	_, err := o.run(ctx, "mount", "-t", "ext4", "-o", "loop,nosuid,nodev", img, dir)
	return err
}

func (o *Ops) umount(ctx context.Context, dir string) error {
	if !Mounted(dir) {
		return nil
	}
	if _, err := o.run(ctx, "umount", dir); err != nil {
		if strings.Contains(err.Error(), "busy") {
			return &Error{CodeBusy, "the server's disk is in use; stop the server first"}
		}
		return err
	}
	return nil
}

// MountAll re-mounts every server image that is not mounted (after a reboot nothing is, and Ensure only runs when a
// server is created or started, so until then a stopped server's folder looks empty although its image holds all files).
// A folder that already holds loose files is left alone and reported: it is not guessed which copy is current.
func (o *Ops) MountAll(ctx context.Context) (mounted int, problems []string) {
	imgs, _ := filepath.Glob(filepath.Join(o.Root, "quota", "*.img"))
	for _, img := range imgs {
		id := strings.TrimSuffix(filepath.Base(img), ".img")
		if checkID(id) != nil {
			continue
		}
		dir := o.dir(id)
		if Mounted(dir) {
			continue
		}
		if err := os.MkdirAll(dir, 0o750); err != nil {
			problems = append(problems, fmt.Sprintf("%s: %v", id, err))
			continue
		}
		if !dirEmpty(dir) {
			problems = append(problems, fmt.Sprintf("%s: not mounted, and its folder holds loose files next to the disk image; left untouched", id))
			continue
		}
		if err := o.mount(ctx, img, dir); err != nil {
			problems = append(problems, fmt.Sprintf("%s: %v", id, err))
			continue
		}
		o.chown(dir)
		mounted++
	}
	return mounted, problems
}

// Ensure implements Quotaer.
func (o *Ops) Ensure(ctx context.Context, id string, mb int64) error {
	if err := checkID(id); err != nil {
		return err
	}
	if mb < minMB || mb > maxMB {
		return &Error{CodeBad, fmt.Sprintf("size must be %d..%d MiB", minMB, maxMB)}
	}
	dir, img, want := o.dir(id), o.img(id), ImageBytes(mb)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	if err := o.prepareImageDir(); err != nil {
		return err
	}
	st, statErr := os.Stat(img)
	switch {
	case Mounted(dir):
		if statErr != nil {
			return &Error{CodeConflict, "the data directory is a mount point but has no Enderite image; refusing to touch it"}
		}
		return o.resize(ctx, dir, img, st.Size(), want)
	case statErr == nil:
		if !dirEmpty(dir) {
			return &Error{CodeConflict, "both a disk image and loose files exist for this server; refusing to guess which is current"}
		}
		if err := o.mount(ctx, img, dir); err != nil {
			return err
		}
		o.chown(dir)
		return o.resize(ctx, dir, img, st.Size(), want)
	default:
		return o.create(ctx, dir, img, want)
	}
}

// create makes a new image and moves any existing files into it.
func (o *Ops) create(ctx context.Context, dir, img string, want int64) error {
	var used int64
	migrate := !dirEmpty(dir)
	if migrate {
		used = treeBytes(dir)
		if used > want*95/100 {
			return &Error{CodeTooSmall, fmt.Sprintf("the existing data (%d MiB) does not fit in the new limit", used/mib)}
		}
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = o.umount(ctx, dir+".migrate")
			_ = os.Remove(dir + ".migrate")
			_ = os.Remove(img)
		}
	}()
	f, err := os.OpenFile(img, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if err := f.Truncate(want); err != nil {
		f.Close()
		return err
	}
	f.Close()
	if _, err := o.run(ctx, "mkfs.ext4", "-q", "-F", "-m", "0", "-L", "enderite", "-E", "lazy_itable_init=1,lazy_journal_init=1", img); err != nil {
		return err
	}
	if migrate {
		tmp := dir + ".migrate"
		if err := os.MkdirAll(tmp, 0o700); err != nil {
			return err
		}
		if _, err := o.run(ctx, "mount", "-t", "ext4", "-o", "loop,nosuid,nodev", img, tmp); err != nil {
			return err
		}
		if _, err := o.run(ctx, "cp", "-a", "--reflink=auto", dir+"/.", tmp+"/"); err != nil {
			return fmt.Errorf("copying the existing files into the quota image: %w", err)
		}
		if err := o.umount(ctx, tmp); err != nil {
			return err
		}
		_ = os.Remove(tmp)
		// the copy is complete and verified by cp's exit status: now the loose files can go
		es, _ := os.ReadDir(dir)
		for _, e := range es {
			if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
				return err
			}
		}
	}
	if err := o.mount(ctx, img, dir); err != nil {
		return err
	}
	cleanup = false
	o.chown(dir)
	return nil
}

// resize grows or shrinks the filesystem offline (the server is stopped whenever its size changes; a busy filesystem is
// refused). Offline resizing also works where the kernel does not allow online resize.
func (o *Ops) resize(ctx context.Context, dir, img string, cur, want int64) error {
	if cur == want {
		return nil
	}
	if want < cur {
		if used := treeBytes(dir); used > want*95/100 {
			return &Error{CodeTooSmall, fmt.Sprintf("the server uses %d MiB, which does not fit in the new limit", used/mib)}
		}
	}
	if err := o.umount(ctx, dir); err != nil {
		return err
	}
	remount := func() error {
		if err := o.mount(ctx, img, dir); err != nil {
			return err
		}
		o.chown(dir)
		return nil
	}
	if _, err := o.run(ctx, "e2fsck", "-f", "-p", img); !fsckOK(err) {
		_ = remount()
		return err
	}
	if want > cur {
		if err := os.Truncate(img, want); err != nil {
			_ = remount()
			return err
		}
		if _, err := o.run(ctx, "resize2fs", img); err != nil {
			_ = os.Truncate(img, cur)
			_ = remount()
			return err
		}
		return remount()
	}
	if _, err := o.run(ctx, "resize2fs", img, fmt.Sprintf("%dK", want/1024)); err != nil {
		_ = remount()
		return &Error{CodeTooSmall, "the files do not fit in the new limit: " + err.Error()}
	}
	if err := os.Truncate(img, want); err != nil {
		_ = remount()
		return err
	}
	return remount()
}

// Retire implements Quotaer.
func (o *Ops) Retire(ctx context.Context, id string) error {
	if err := checkID(id); err != nil {
		return err
	}
	if err := o.umount(ctx, o.dir(id)); err != nil {
		return err
	}
	if _, err := os.Stat(o.img(id)); err != nil {
		return nil
	}
	_ = os.Remove(o.oldImg(id))
	return os.Rename(o.img(id), o.oldImg(id))
}

// RestoreDone implements Quotaer.
func (o *Ops) RestoreDone(ctx context.Context, id string, ok bool) error {
	if err := checkID(id); err != nil {
		return err
	}
	if ok {
		_ = os.Remove(o.oldImg(id))
		return nil
	}
	if _, err := os.Stat(o.oldImg(id)); err != nil {
		return nil
	}
	if err := o.umount(ctx, o.dir(id)); err != nil {
		return err
	}
	_ = os.Remove(o.img(id))
	return os.Rename(o.oldImg(id), o.img(id))
}

// Destroy implements Quotaer.
func (o *Ops) Destroy(ctx context.Context, id string) error {
	if err := checkID(id); err != nil {
		return err
	}
	if err := o.umount(ctx, o.dir(id)); err != nil {
		return err
	}
	_ = os.Remove(o.img(id))
	_ = os.Remove(o.oldImg(id))
	return nil
}

// prepareImageDir creates <root>/quota with mode 0711: the daemon (another user) cannot list it or read the images
// (each is 0600), but it can look up the size of an image whose name it knows, so the Storage page counts them.
func (o *Ops) prepareImageDir() error {
	d := filepath.Join(o.Root, "quota")
	if err := os.MkdirAll(d, 0o711); err != nil {
		return err
	}
	return os.Chmod(d, 0o711)
}

// PrepareImageDir fixes the mode of an image folder made by an older version (0700, which hid every image's size).
func (o *Ops) PrepareImageDir() error {
	if _, err := os.Stat(filepath.Join(o.Root, "quota")); err != nil {
		return nil
	}
	return o.prepareImageDir()
}

// Trim hands the blocks that files inside a server's disk no longer use back to the host disk (fstrim). A disk image
// starts sparse and only grows: without this, space freed by deleting worlds, logs or old jars stays allocated in the
// image file forever. Trimming a mounted filesystem is safe while the server runs. It returns fstrim's one-line report.
func (o *Ops) Trim(ctx context.Context, id string) (string, error) {
	if err := checkID(id); err != nil {
		return "", err
	}
	dir := o.dir(id)
	if !Mounted(dir) {
		return "", nil
	}
	out, err := o.run(ctx, "fstrim", "-v", dir)
	return strings.TrimSpace(string(out)), err
}

// MountedIDs lists the servers whose disk image is currently mounted.
func (o *Ops) MountedIDs() []string {
	imgs, _ := filepath.Glob(filepath.Join(o.Root, "quota", "*.img"))
	var ids []string
	for _, img := range imgs {
		id := strings.TrimSuffix(filepath.Base(img), ".img")
		if checkID(id) == nil && Mounted(o.dir(id)) {
			ids = append(ids, id)
		}
	}
	return ids
}

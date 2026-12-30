// Package backup creates, verifies, restores and deletes server backups (tar.gz archives), locally and in S3.
package backup

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/xii69/enderite/daemon/internal/fswalk"
	"github.com/xii69/enderite/daemon/internal/jobs"
	"github.com/xii69/enderite/daemon/internal/pflate"
	"github.com/xii69/enderite/daemon/internal/quota"
	"github.com/xii69/enderite/daemon/internal/s3"
)

var idRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// ValidID reports whether s is a UUID (server and backup ids).
func ValidID(s string) bool { return idRe.MatchString(s) }

const (
	MaxExcludes   = 100
	defaultMaxRaw = int64(1) << 40 // 1 TiB cap when the caller gives none
)

type Service struct {
	Root string // dataRoot
	User string // uid:gid the server files belong to (used when the daemon runs as root)
	Jobs *jobs.Store
	// Quota, when set, means server directories are quota-limited mount points that must be retired before a swap.
	Quota quota.Quotaer
}

type CreateRequest struct {
	BackupID  string     `json:"backupId"`
	Exclude   []string   `json:"exclude"`
	S3        *s3.Config `json:"s3,omitempty"`
	Key       string     `json:"key,omitempty"`
	KeepLocal bool       `json:"keepLocal"`
}

type RestoreRequest struct {
	BackupID string     `json:"backupId"`
	SHA256   string     `json:"sha256"`
	S3       *s3.Config `json:"s3,omitempty"`
	Key      string     `json:"key,omitempty"`
	MaxBytes int64      `json:"maxBytes"`
	// DiskMb is the server's disk limit; with a quota service the restored files are moved into a fresh limited filesystem.
	DiskMb int64 `json:"diskMb"`
}

type DeleteRequest struct {
	S3  *s3.Config `json:"s3,omitempty"`
	Key string     `json:"key,omitempty"`
}

func (s *Service) ServerDir(id string) string { return filepath.Join(s.Root, "servers", id) }
func (s *Service) File(serverID, backupID string) string {
	return filepath.Join(s.Root, "backups", serverID, backupID+".tar.gz")
}

func (s *Service) ids() (int, int, bool) {
	if os.Geteuid() != 0 {
		return 0, 0, false
	}
	parts := strings.SplitN(s.User, ":", 2)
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

// ValidateExcludes checks the user-supplied glob patterns.
func ValidateExcludes(ex []string) error {
	if len(ex) > MaxExcludes {
		return fmt.Errorf("at most %d exclude patterns", MaxExcludes)
	}
	for _, p := range ex {
		if p == "" || len(p) > 200 || strings.ContainsRune(p, 0) || strings.HasPrefix(p, "/") {
			return fmt.Errorf("invalid exclude pattern %q", p)
		}
		if _, err := path.Match(strings.TrimSuffix(p, "/"), "x"); err != nil {
			return fmt.Errorf("invalid exclude pattern %q: %v", p, err)
		}
	}
	return nil
}

func excluded(patterns []string, rel string) bool {
	base := path.Base(rel)
	for _, p := range patterns {
		p = strings.TrimSuffix(p, "/")
		if ok, _ := path.Match(p, rel); ok {
			return true
		}
		if ok, _ := path.Match(p, base); ok {
			return true
		}
	}
	return false
}

type hashingWriter struct {
	w io.Writer
	h interface {
		Write([]byte) (int, error)
		Sum([]byte) []byte
	}
	n int64
}

func (h *hashingWriter) Write(b []byte) (int, error) {
	n, err := h.w.Write(b)
	h.h.Write(b[:n])
	h.n += int64(n)
	return n, err
}

// Create archives the server directory. It never follows symlinks (they are skipped), reads through os.Root so a
// planted link cannot pull in files from elsewhere on the host, and writes the archive atomically.
func (s *Service) Create(ctx context.Context, jobID, serverID string, req CreateRequest) {
	err := s.create(ctx, jobID, serverID, req)
	s.Jobs.Finish(jobID, err)
}

func (s *Service) create(ctx context.Context, jobID, serverID string, req CreateRequest) error {
	if !ValidID(serverID) || !ValidID(req.BackupID) {
		return errors.New("invalid id")
	}
	if err := ValidateExcludes(req.Exclude); err != nil {
		return err
	}
	if req.S3 != nil && req.Key == "" {
		return errors.New("an object key is required for S3 uploads")
	}
	srvDir := s.ServerDir(serverID)
	if quota.Detached(srvDir) {
		// the folder is not the server's disk: an archive of it would be empty, and retention could then drop good backups
		return errors.New("this server's disk is not mounted, so its folder does not show its files; no backup was made. Start the server (that mounts its disk) or restart the daemon on its node")
	}
	root, err := os.OpenRoot(srvDir)
	if err != nil {
		return fmt.Errorf("open server directory: %w", err)
	}
	defer root.Close()
	fsys := root.FS()

	// Pass 1: total size for progress.
	var sum atomic.Int64
	fswalk.Entries(fsys, ".", func() bool { return ctx.Err() != nil }, func(p string, d fs.DirEntry) bool {
		if (d.IsDir() && quota.Reserved(srvDir, p)) || excluded(req.Exclude, p) {
			return false
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				sum.Add(info.Size())
			}
		}
		return true
	})
	total := sum.Load()

	dst := s.File(serverID, req.BackupID)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	part := dst + ".part"
	out, err := os.OpenFile(part, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	cleanup := func() { out.Close(); os.Remove(part) }
	hw := &hashingWriter{w: out, h: sha256.New()}
	gz := pflate.NewGzipWriter(hw, pflate.Workers())
	tw := tar.NewWriter(gz)

	var done int64
	skipped := 0
	files := fswalk.NewOpener(root)
	defer files.Close()
	buf := make([]byte, 128<<10)
	walkErr := fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err != nil {
			s.Jobs.Logf(jobID, "skipped "+p+": "+err.Error())
			return nil
		}
		if p == "." {
			return nil
		}
		if d.IsDir() && quota.Reserved(srvDir, p) {
			return fs.SkipDir
		}
		if excluded(req.Exclude, p) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		switch {
		case d.IsDir():
			return tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: p + "/", Mode: int64(info.Mode().Perm()), ModTime: info.ModTime()})
		case d.Type().IsRegular():
			f, err := files.Open(p)
			if err != nil {
				s.Jobs.Logf(jobID, "skipped "+p+": "+err.Error())
				return nil
			}
			defer f.Close()
			st, err := f.Stat()
			if err != nil || !st.Mode().IsRegular() {
				return nil
			}
			size := st.Size()
			if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: p, Mode: int64(st.Mode().Perm()), Size: size, ModTime: st.ModTime()}); err != nil {
				return err
			}
			n, err := io.CopyBuffer(tw, io.LimitReader(f, size), buf) // one buffer for all files
			if err != nil {
				return err
			}
			if n < size { // the file shrank while a running server rewrote it: keep the archive well-formed
				s.Jobs.Logf(jobID, fmt.Sprintf("warning: %s changed while being read", p))
				if _, err := io.CopyN(tw, zeroReader{}, size-n); err != nil {
					return err
				}
			}
			done += size
			if total > 0 {
				pct := int(done * 80 / total)
				s.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = pct })
			}
		default:
			skipped++ // symlinks, sockets, devices
		}
		return nil
	})
	if walkErr == nil {
		walkErr = tw.Close()
	}
	if walkErr == nil {
		walkErr = gz.Close()
	}
	if walkErr == nil {
		walkErr = out.Sync()
	}
	if walkErr != nil {
		cleanup()
		return walkErr
	}
	if err := out.Close(); err != nil {
		os.Remove(part)
		return err
	}
	if err := os.Rename(part, dst); err != nil {
		os.Remove(part)
		return err
	}
	sha := hex.EncodeToString(hw.h.Sum(nil))
	s.Jobs.Update(jobID, func(j *jobs.Job) { j.SHA256, j.Size, j.Progress = sha, hw.n, 80 })
	s.Jobs.Logf(jobID, fmt.Sprintf("archive written: %d bytes, sha256 %s (%d special files skipped)", hw.n, sha, skipped))

	if req.S3 != nil {
		cl, err := s3.New(*req.S3)
		if err != nil {
			return err
		}
		f, err := os.Open(dst)
		if err != nil {
			return err
		}
		defer f.Close()
		s.Jobs.Logf(jobID, "uploading to s3://"+req.S3.Bucket+"/"+req.Key)
		if err := cl.Put(ctx, req.Key, f, hw.n, sha, func(d, t int64) {
			s.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 80 + int(d*20/max64(t, 1)) })
		}); err != nil {
			if !req.KeepLocal {
				return fmt.Errorf("upload failed (the local archive was kept): %w", err)
			}
			return fmt.Errorf("upload failed: %w", err)
		}
		s.Jobs.Logf(jobID, "upload complete")
		if !req.KeepLocal {
			os.Remove(dst)
		}
	}
	return nil
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 0
	}
	return len(p), nil
}

// FileSHA256 hashes a file.
func FileSHA256(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Restore replaces the server directory with the archive's contents. The archive is hash-verified first, extracted
// into a temporary sibling directory with strict path checks, and only then swapped in, so a bad or hostile archive
// can never leave the server half-restored. The caller must have verified that the server is stopped and must hold
// the per-server lock.
func (s *Service) Restore(ctx context.Context, jobID, serverID string, req RestoreRequest) {
	s.Jobs.Finish(jobID, s.restore(ctx, jobID, serverID, req))
}

func (s *Service) restore(ctx context.Context, jobID, serverID string, req RestoreRequest) error {
	if !ValidID(serverID) || !ValidID(req.BackupID) {
		return errors.New("invalid id")
	}
	if len(req.SHA256) != 64 {
		return errors.New("the expected sha256 is required")
	}
	src := s.File(serverID, req.BackupID)
	if _, err := os.Stat(src); errors.Is(err, os.ErrNotExist) {
		if req.S3 == nil {
			return errors.New("the backup file is not on this node and no S3 destination was given")
		}
		cl, err := s3.New(*req.S3)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(src), 0o750); err != nil {
			return err
		}
		s.Jobs.Logf(jobID, "downloading from s3://"+req.S3.Bucket+"/"+req.Key)
		tmp := src + ".dl"
		f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
		if err != nil {
			return err
		}
		_, err = cl.Get(ctx, req.Key, f)
		f.Close()
		if err != nil {
			os.Remove(tmp)
			return err
		}
		if got, err := FileSHA256(tmp); err != nil || got != req.SHA256 {
			os.Remove(tmp)
			return errors.New("the downloaded archive does not match the recorded sha256; refusing to restore")
		}
		if err := os.Rename(tmp, src); err != nil {
			return err
		}
	}
	s.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 10 })
	got, err := FileSHA256(src)
	if err != nil {
		return err
	}
	if got != req.SHA256 {
		return errors.New("the archive does not match the recorded sha256 (corrupted or tampered); refusing to restore")
	}
	s.Jobs.Logf(jobID, "archive verified")
	s.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 25 })

	serversDir := filepath.Join(s.Root, "servers")
	tmpDir := filepath.Join(serversDir, ".restore-"+serverID+"-"+randHex(4))
	if err := os.Mkdir(tmpDir, 0o755); err != nil {
		return err
	}
	cleanTmp := true
	defer func() {
		if cleanTmp {
			os.RemoveAll(tmpDir)
		}
	}()
	if uid, gid, ok := s.ids(); ok {
		_ = os.Chown(tmpDir, uid, gid)
	}
	max := req.MaxBytes
	if max <= 0 {
		max = defaultMaxRaw
	}
	n, err := s.extract(ctx, src, tmpDir, max)
	if err != nil {
		return err
	}
	s.Jobs.Logf(jobID, fmt.Sprintf("extracted %d bytes", n))
	s.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 85 })

	dir := s.ServerDir(serverID)
	old := filepath.Join(serversDir, ".old-"+serverID+"-"+randHex(4))
	retired := false
	if s.Quota != nil {
		// the data directory is a mount point: unmount it and set its image aside (kept until the restore has succeeded)
		if err := s.Quota.Retire(ctx, serverID); err != nil {
			return fmt.Errorf("could not release the server's disk: %w", err)
		}
		retired = true
	}
	hadOld := true
	if err := os.Rename(dir, old); err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			if retired {
				_ = s.Quota.RestoreDone(ctx, serverID, false)
			}
			return fmt.Errorf("could not move the current data aside: %w", err)
		}
		hadOld = false
	}
	if err := os.Rename(tmpDir, dir); err != nil {
		if hadOld {
			_ = os.Rename(old, dir)
		}
		if retired {
			_ = s.Quota.RestoreDone(ctx, serverID, false)
		}
		return fmt.Errorf("could not move the restored data into place (the original was put back): %w", err)
	}
	cleanTmp = false
	if retired && req.DiskMb > 0 {
		if err := s.Quota.Ensure(ctx, serverID, req.DiskMb); err != nil {
			// undo: drop the restored files and bring the original image back
			_ = os.RemoveAll(dir)
			_ = os.MkdirAll(dir, 0o750)
			_ = s.Quota.RestoreDone(ctx, serverID, false)
			_ = os.RemoveAll(old)
			return fmt.Errorf("the restored data could not be placed under the disk limit (the original was kept): %w", err)
		}
	}
	if retired {
		_ = s.Quota.RestoreDone(ctx, serverID, true)
	}
	if hadOld {
		if err := os.RemoveAll(old); err != nil {
			s.Jobs.Logf(jobID, "warning: could not remove the previous data: "+err.Error())
		}
	}
	s.Jobs.Logf(jobID, "restore complete")
	return nil
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// extract unpacks into dest through an os.Root. Only directories and regular files are accepted: any link, device or
// odd entry aborts the whole restore, as do absolute paths, ".." and archives larger than maxBytes (decompression bombs).
func (s *Service) extract(ctx context.Context, archive, dest string, maxBytes int64) (int64, error) {
	f, err := os.Open(archive)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return 0, fmt.Errorf("not a gzip archive: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	root, err := os.OpenRoot(dest)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	uid, gid, doChown := s.ids()

	var written int64
	for {
		if err := ctx.Err(); err != nil {
			return written, err
		}
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return written, nil
		}
		if err != nil {
			return written, fmt.Errorf("corrupt archive: %w", err)
		}
		name, err := cleanName(h.Name)
		if err != nil {
			return written, err
		}
		if name == "" {
			continue
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := mkdirAll(root, name, 0o755); err != nil {
				return written, err
			}
			if doChown {
				_ = os.Chown(filepath.Join(dest, filepath.FromSlash(name)), uid, gid)
			}
		case tar.TypeReg:
			if h.Size < 0 || written+h.Size > maxBytes {
				return written, fmt.Errorf("the archive is larger than the allowed %d bytes", maxBytes)
			}
			if dir := path.Dir(name); dir != "." {
				if err := mkdirAll(root, dir, 0o755); err != nil {
					return written, err
				}
			}
			out, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, os.FileMode(h.Mode&0o777)|0o200)
			if err != nil {
				return written, fmt.Errorf("%s: %w", name, err)
			}
			n, err := io.Copy(out, io.LimitReader(tr, h.Size))
			written += n
			if err == nil && n != h.Size {
				err = io.ErrUnexpectedEOF
			}
			if err == nil {
				_ = out.Chmod(os.FileMode(h.Mode & 0o777))
				if doChown {
					_ = out.Chown(uid, gid)
				}
			}
			cerr := out.Close()
			if err == nil {
				err = cerr
			}
			if err != nil {
				return written, fmt.Errorf("%s: %w", name, err)
			}
			_ = os.Chtimes(filepath.Join(dest, filepath.FromSlash(name)), h.ModTime, h.ModTime)
		default:
			return written, fmt.Errorf("unsupported entry %q (type %c): backups only contain files and directories", h.Name, h.Typeflag)
		}
	}
}

func cleanName(n string) (string, error) {
	if strings.ContainsRune(n, 0) || strings.Contains(n, "\\") {
		return "", fmt.Errorf("unsafe path in archive: %q", n)
	}
	if strings.HasPrefix(n, "/") {
		return "", fmt.Errorf("absolute path in archive: %q", n)
	}
	c := path.Clean(n)
	if c == "." {
		return "", nil
	}
	if c == ".." || strings.HasPrefix(c, "../") {
		return "", fmt.Errorf("path escapes the server directory: %q", n)
	}
	return c, nil
}

func mkdirAll(root *os.Root, rel string, perm os.FileMode) error {
	cur := ""
	for _, part := range strings.Split(rel, "/") {
		cur = path.Join(cur, part)
		if err := root.Mkdir(cur, perm); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
	}
	return nil
}

// Delete removes the local file and, when configured, the S3 object. Missing files are not errors.
func (s *Service) Delete(ctx context.Context, serverID, backupID string, req DeleteRequest) error {
	if !ValidID(serverID) || !ValidID(backupID) {
		return errors.New("invalid id")
	}
	if err := os.Remove(s.File(serverID, backupID)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if req.S3 != nil && req.Key != "" {
		cl, err := s3.New(*req.S3)
		if err != nil {
			return err
		}
		return cl.Delete(ctx, req.Key)
	}
	return nil
}

// SaveUpload stores a backup archive sent by the panel (a server transfer between nodes) as the node-local copy of
// backupID. The body is streamed to a .part file, checked against the hash the request signature covers, and only then
// renamed into place; any failure leaves nothing behind. It does not unpack anything.
func (s *Service) SaveUpload(serverID, backupID string, body interface {
	io.Reader
	Check() error
}) (string, int64, error) {
	if !ValidID(serverID) || !ValidID(backupID) {
		return "", 0, errors.New("invalid id")
	}
	dst := s.File(serverID, backupID)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return "", 0, err
	}
	part := dst + ".up"
	f, err := os.OpenFile(part, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return "", 0, err
	}
	h := sha256.New()
	n, cpErr := io.Copy(io.MultiWriter(f, h), body)
	closeErr := f.Close()
	fail := func(e error) (string, int64, error) { _ = os.Remove(part); return "", 0, e }
	if cpErr != nil || closeErr != nil {
		return fail(fmt.Errorf("upload failed: %w", errors.Join(cpErr, closeErr)))
	}
	if err := body.Check(); err != nil {
		return fail(err)
	}
	if err := os.Rename(part, dst); err != nil {
		return fail(err)
	}
	if uid, gid, ok := s.ids(); ok {
		_ = os.Chown(dst, uid, gid)
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

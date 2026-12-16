package servers

// Managed Java runtimes: a JDK downloaded from a known vendor (or from a URL with a checksum the administrator supplies),
// unpacked below <dataRoot>/java/<id> and mounted read-only into the containers of servers that choose it.

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/xii69/enderite/daemon/internal/jobs"
)

const (
	JavaMount        = "/opt/java"
	MaxJavaArchive   = 1 << 30
	maxJavaMetaBytes = 4 << 20
	javaProbeTimeout = 90 * time.Second
)

// Caps on what an archive may unpack to (variables so tests can lower them).
var (
	maxJavaUnpacked int64 = 3 << 30
	maxJavaEntries        = 60000
)

// JavaPresetMajors are the LTS lines offered as one-click installs.
var JavaPresetMajors = []int{8, 11, 17, 21, 25}

// JavaHosts is the download allow-list per vendor. A redirect may not leave it. "custom" downloads are limited to the
// host of the URL the administrator gave (and its redirects must stay on that host).
var JavaHosts = map[string][]string{
	"corretto": {"corretto.aws"},
	"temurin":  {"api.adoptium.net", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"},
}

type JavaRequest struct {
	Vendor string `json:"vendor"` // corretto | temurin | custom
	Major  int    `json:"major"`  // presets: 8|11|17|21|25; custom: informational, the probed version wins
	Image  string `json:"image"`  // base image the runtime is probed in (and later runs in)
	URL    string `json:"url"`    // custom only: https URL of a .tar.gz JDK/JRE
	SHA256 string `json:"sha256"` // custom only: required
}

type JavaInfo struct {
	ID          string    `json:"id"`
	Vendor      string    `json:"vendor"`
	Major       int       `json:"major"`
	Version     string    `json:"version"`     // e.g. 21.0.5
	VersionText string    `json:"versionText"` // the first lines `java -version` printed
	Source      string    `json:"source"`
	SHA256      string    `json:"sha256"`
	SizeBytes   int64     `json:"sizeBytes"`
	Arch        string    `json:"arch"`
	InstalledAt time.Time `json:"installedAt"`
}

func (in *Installer) javaRoot() string          { return filepath.Join(in.Root, "java") }
func (in *Installer) JavaDir(id string) string  { return filepath.Join(in.javaRoot(), id) }
func (in *Installer) javaMeta(id string) string { return filepath.Join(in.javaRoot(), id+".json") }

// JavaDir is where a runtime lives (used for the container bind mount).
func (m *Manager) JavaDir(id string) string { return filepath.Join(m.Root, "java", id) }

// JavaInstalled reports whether the runtime has a usable bin/java.
func (m *Manager) JavaInstalled(id string) bool {
	if !ValidID(id) {
		return false
	}
	st, err := os.Stat(filepath.Join(m.JavaDir(id), "bin", "java"))
	return err == nil && st.Mode().IsRegular()
}

func vendorArch(vendor string) (string, error) {
	switch runtime.GOARCH {
	case "amd64":
		return "x64", nil
	case "arm64":
		return "aarch64", nil
	}
	return "", fmt.Errorf("no %s build for CPU architecture %s", vendor, runtime.GOARCH)
}

var (
	sha256Re      = regexp.MustCompile(`^[0-9a-f]{64}$`)
	javaVersionRe = regexp.MustCompile(`version "([^"]+)"`)
)

// InstallJava runs an install as a job. Blocking; callers run it in a goroutine.
func (in *Installer) InstallJava(ctx context.Context, jobID, id string, req JavaRequest) {
	info, err := in.installJava(ctx, jobID, id, req)
	if err == nil {
		b, _ := json.Marshal(info)
		in.Jobs.Update(jobID, func(j *jobs.Job) {
			j.SHA256, j.Verified, j.Size, j.Detail = info.SHA256, true, info.SizeBytes, string(b)
		})
	}
	in.Jobs.Finish(jobID, err)
}

func (in *Installer) installJava(ctx context.Context, jobID, id string, req JavaRequest) (*JavaInfo, error) {
	if !ValidID(id) {
		return nil, errors.New("invalid runtime id")
	}
	if !imageRe.MatchString(req.Image) {
		return nil, errors.New("invalid image")
	}
	arch, err := vendorArch(req.Vendor)
	if err != nil && req.Vendor != "custom" {
		return nil, err
	}
	if err := os.MkdirAll(in.javaRoot(), 0o750); err != nil {
		return nil, err
	}
	link, sum, hosts, err := in.resolveJava(ctx, jobID, req, arch)
	if err != nil {
		return nil, err
	}
	if err := in.ensureImage(ctx, jobID, req.Image); err != nil {
		return nil, err
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 5 })

	archive := filepath.Join(in.javaRoot(), ".dl-"+id+".tar.gz")
	defer os.Remove(archive)
	if err := in.downloadArchive(ctx, jobID, link, sum, archive, hosts, req.Vendor == "custom"); err != nil {
		return nil, err
	}
	partial := in.JavaDir(id) + ".partial"
	_ = os.RemoveAll(partial)
	defer os.RemoveAll(partial)
	in.Jobs.Logf(jobID, "Unpacking")
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 70 })
	size, err := ExtractTarGz(archive, partial, func(s string) { in.Jobs.Logf(jobID, s) })
	if err != nil {
		return nil, err
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 85 })
	text, err := in.probeJava(ctx, jobID, req.Image, partial)
	if err != nil {
		return nil, err
	}
	ver, major, err := ParseJavaVersion(text)
	if err != nil {
		return nil, err
	}
	if req.Vendor != "custom" && req.Major != major {
		return nil, fmt.Errorf("the download is Java %d, expected %d", major, req.Major)
	}
	_ = os.Chmod(partial, 0o755)
	_ = os.RemoveAll(in.JavaDir(id))
	if err := os.Rename(partial, in.JavaDir(id)); err != nil {
		return nil, err
	}
	info := &JavaInfo{ID: id, Vendor: req.Vendor, Major: major, Version: ver, VersionText: text, Source: link, SHA256: sum, SizeBytes: size, Arch: runtime.GOARCH, InstalledAt: time.Now().UTC()}
	b, _ := json.Marshal(info)
	if err := writeFileAtomic(in.javaMeta(id), b); err != nil {
		return nil, err
	}
	in.Jobs.Logf(jobID, fmt.Sprintf("Installed Java %s", ver))
	return info, nil
}

func writeFileAtomic(p string, b []byte) error {
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o640); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// ListJava returns the installed runtimes, oldest first.
func (in *Installer) ListJava() ([]JavaInfo, error) {
	es, err := os.ReadDir(in.javaRoot())
	if errors.Is(err, os.ErrNotExist) {
		return []JavaInfo{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []JavaInfo{}
	for _, e := range es {
		n := e.Name()
		if !strings.HasSuffix(n, ".json") || !ValidID(strings.TrimSuffix(n, ".json")) {
			continue
		}
		b, err := os.ReadFile(filepath.Join(in.javaRoot(), n))
		if err != nil {
			continue
		}
		var ji JavaInfo
		if json.Unmarshal(b, &ji) != nil || ji.ID != strings.TrimSuffix(n, ".json") {
			continue
		}
		if st, err := os.Stat(filepath.Join(in.JavaDir(ji.ID), "bin", "java")); err != nil || !st.Mode().IsRegular() {
			continue // metadata without files is not an installed runtime
		}
		out = append(out, ji)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].InstalledAt.Before(out[j].InstalledAt) })
	return out, nil
}

// RemoveJava deletes a runtime. The API refuses while a server uses it; the daemon only checks the id.
func (in *Installer) RemoveJava(id string) error {
	if !ValidID(id) {
		return errors.New("invalid runtime id")
	}
	if err := os.RemoveAll(in.JavaDir(id)); err != nil {
		return err
	}
	if err := os.Remove(in.javaMeta(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (in *Installer) resolveJava(ctx context.Context, jobID string, req JavaRequest, arch string) (link, sum string, hosts []string, err error) {
	switch req.Vendor {
	case "corretto", "temurin":
		ok := false
		for _, m := range JavaPresetMajors {
			ok = ok || m == req.Major
		}
		if !ok {
			return "", "", nil, fmt.Errorf("Java %d is not offered as a download (choose one of %v) - use a custom URL", req.Major, JavaPresetMajors)
		}
		hosts = JavaHosts[req.Vendor]
	case "custom":
		u, perr := url.Parse(req.URL)
		if perr != nil || u.Host == "" {
			return "", "", nil, errors.New("invalid download URL")
		}
		if req.SHA256 = strings.ToLower(req.SHA256); !sha256Re.MatchString(req.SHA256) {
			return "", "", nil, errors.New("a sha256 checksum (64 hex digits) is required for a custom download")
		}
		if err := in.hostAllowedIn(u, []string{u.Hostname()}); err != nil {
			return "", "", nil, err
		}
		return req.URL, req.SHA256, []string{u.Hostname()}, nil
	default:
		return "", "", nil, fmt.Errorf("unknown vendor %q", req.Vendor)
	}
	base := in.javaBase(req.Vendor)
	if bu, e := url.Parse(base); e == nil && in.AllowHTTP && bu.Scheme == "http" {
		hosts = append(append([]string{}, hosts...), bu.Hostname()) // tests only: the override origin and its downloads
	}
	switch req.Vendor {
	case "corretto":
		file := fmt.Sprintf("amazon-corretto-%d-%s-linux-jdk.tar.gz", req.Major, arch)
		in.Jobs.Logf(jobID, "Looking up the checksum for "+file)
		b, e := in.getSmall(ctx, base+"/downloads/latest_sha256/"+file, hosts, 1024)
		if e != nil {
			return "", "", nil, e
		}
		f := strings.Fields(string(b))
		if len(f) == 0 || !sha256Re.MatchString(strings.ToLower(f[0])) {
			return "", "", nil, errors.New("Corretto published no usable sha256 checksum")
		}
		return base + "/downloads/latest/" + file, strings.ToLower(f[0]), hosts, nil
	default: // temurin
		in.Jobs.Logf(jobID, "Asking the Adoptium API for the latest release")
		b, e := in.getSmall(ctx, fmt.Sprintf("%s/v3/assets/latest/%d/hotspot?architecture=%s&image_type=jdk&os=linux&vendor=eclipse", base, req.Major, arch), hosts, maxJavaMetaBytes)
		if e != nil {
			return "", "", nil, e
		}
		l, s, e := ParseAdoptium(b, arch)
		return l, s, hosts, e
	}
}

// javaBase is the vendor API origin; tests point it at a local server through AllowHTTP + JavaBaseOverride.
func (in *Installer) javaBase(vendor string) string {
	if o, ok := in.JavaBaseOverride[vendor]; ok && o != "" && in.AllowHTTP {
		return strings.TrimRight(o, "/")
	}
	if vendor == "corretto" {
		return "https://corretto.aws"
	}
	return "https://api.adoptium.net"
}

// ParseAdoptium picks the JDK package for arch out of an Adoptium /v3/assets/latest answer.
func ParseAdoptium(b []byte, arch string) (link, sum string, err error) {
	var rel []struct {
		Binary struct {
			Arch      string `json:"architecture"`
			ImageType string `json:"image_type"`
			OS        string `json:"os"`
			Package   struct {
				Link     string `json:"link"`
				Checksum string `json:"checksum"`
			} `json:"package"`
		} `json:"binary"`
	}
	if err := json.Unmarshal(b, &rel); err != nil {
		return "", "", fmt.Errorf("unreadable Adoptium answer: %w", err)
	}
	for _, r := range rel {
		bi := r.Binary
		if bi.OS == "linux" && bi.ImageType == "jdk" && bi.Arch == arch && strings.HasSuffix(bi.Package.Link, ".tar.gz") && sha256Re.MatchString(strings.ToLower(bi.Package.Checksum)) {
			return bi.Package.Link, strings.ToLower(bi.Package.Checksum), nil
		}
	}
	return "", "", errors.New("Adoptium has no matching JDK build with a sha256 checksum")
}

func (in *Installer) getSmall(ctx context.Context, rawURL string, hosts []string, max int64) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if err := in.hostAllowedIn(u, hosts); err != nil {
		return nil, err
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", rawURL, nil)
	req.Header.Set("User-Agent", userAgent)
	resp, err := in.client(hosts).Do(req)
	if err != nil {
		return nil, fmt.Errorf("lookup failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("lookup failed: HTTP %d from %s", resp.StatusCode, u.Host)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, errors.New("lookup answer is too large")
	}
	return b, nil
}

func (in *Installer) downloadArchive(ctx context.Context, jobID, rawURL, want, dest string, hosts []string, custom bool) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if err := in.hostAllowedIn(u, hosts); err != nil {
		return err
	}
	cl := in.client(hosts)
	if custom && !in.AllowHTTP && in.HTTP == nil {
		cl = publicOnlyClient(cl) // a custom URL must not reach into the node's own network
	}
	in.Jobs.Logf(jobID, "Downloading "+u.Host+u.Path)
	req, _ := http.NewRequestWithContext(ctx, "GET", rawURL, nil)
	req.Header.Set("User-Agent", userAgent)
	resp, err := cl.Do(req)
	if err != nil {
		return fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > MaxJavaArchive {
		return errors.New("the archive is larger than the allowed maximum")
	}
	f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	h := sha256.New()
	pr := &progressReader{r: io.LimitReader(resp.Body, MaxJavaArchive+1), h: nil, total: resp.ContentLength, onTick: func(n, total int64) {
		if total > 0 {
			in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 5 + int(float64(n)/float64(total)*65) })
		}
	}}
	n, cpErr := io.Copy(io.MultiWriter(f, h), pr)
	if cerr := f.Close(); cpErr == nil {
		cpErr = cerr
	}
	if cpErr != nil {
		return fmt.Errorf("download failed: %w", cpErr)
	}
	if n > MaxJavaArchive {
		return errors.New("the archive is larger than the allowed maximum")
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		return fmt.Errorf("checksum mismatch: expected sha256 %s, got %s", want, got)
	}
	in.Jobs.Logf(jobID, "Checksum verified (sha256)")
	return nil
}

// publicOnlyClient refuses to connect to loopback, private, link-local and other non-public addresses.
func publicOnlyClient(base *http.Client) *http.Client {
	c := *base
	d := &net.Dialer{Timeout: 15 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return err
		}
		if ip := net.ParseIP(host); ip == nil || !IsPublicIP(ip) {
			return fmt.Errorf("refusing to connect to non-public address %s", host)
		}
		return nil
	}}
	c.Transport = &http.Transport{DialContext: d.DialContext, Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 15 * time.Second}
	return &c
}

// IsPublicIP is false for addresses that point into the machine or its local network.
func IsPublicIP(ip net.IP) bool {
	if ip4 := ip.To4(); ip4 != nil {
		if ip4[0] == 100 && ip4[1]&0xc0 == 64 { // 100.64.0.0/10 carrier-grade NAT
			return false
		}
		if ip4[0] == 0 || ip4[0] >= 240 {
			return false
		}
	}
	return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast())
}

// ParseJavaVersion reads `java -version` output: the full version string and the major (1.8.0_432 → 8).
func ParseJavaVersion(out string) (string, int, error) {
	m := javaVersionRe.FindStringSubmatch(out)
	if m == nil {
		return "", 0, fmt.Errorf("java -version printed nothing recognisable: %.200s", strings.TrimSpace(out))
	}
	v := m[1]
	parts := strings.FieldsFunc(v, func(r rune) bool { return r == '.' || r == '_' || r == '-' || r == '+' })
	if len(parts) == 0 {
		return "", 0, fmt.Errorf("unreadable Java version %q", v)
	}
	n, err := strconv.Atoi(parts[0])
	if err != nil {
		return "", 0, fmt.Errorf("unreadable Java version %q", v)
	}
	if n == 1 && len(parts) > 1 {
		if n, err = strconv.Atoi(parts[1]); err != nil {
			return "", 0, fmt.Errorf("unreadable Java version %q", v)
		}
	}
	if n < 6 || n > 99 {
		return "", 0, fmt.Errorf("unexpected Java version %q", v)
	}
	return v, n, nil
}

// probeJava runs `java -version` from the unpacked runtime inside the base image, as the same user and with the same
// restrictions servers get, so a runtime that cannot start there is rejected before any server depends on it.
func (in *Installer) probeJava(ctx context.Context, jobID, image, dir string) (string, error) {
	pctx, cancel := context.WithTimeout(ctx, javaProbeTimeout)
	defer cancel()
	id := "enderite-javaprobe-" + strings.ReplaceAll(jobID, "/", "")
	cid, err := in.Docker.Create(pctx, id, map[string]any{
		"Image": image, "Cmd": []string{JavaMount + "/bin/java", "-version"}, "User": in.User, "WorkingDir": "/tmp",
		"Env":    []string{"HOME=/tmp", "JAVA_HOME=" + JavaMount},
		"Labels": map[string]string{"enderite.managed": "true", "enderite.javaprobe": "true"},
		"HostConfig": map[string]any{
			"Binds":  []string{dir + ":" + JavaMount + ":ro"},
			"Memory": int64(512) << 20, "MemorySwap": int64(512) << 20, "PidsLimit": int64(256), "NetworkMode": "none",
			"CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"}, "ReadonlyRootfs": true,
			"Tmpfs": map[string]string{"/tmp": "rw,nosuid,size=64m"},
		},
	})
	if err != nil {
		return "", err
	}
	defer in.Docker.Remove(context.Background(), cid, true)
	in.Jobs.Logf(jobID, "Checking the runtime starts")
	if err := in.Docker.Start(pctx, cid); err != nil {
		return "", fmt.Errorf("the runtime cannot start in image %s: %w", image, err)
	}
	code, err := in.Docker.Wait(pctx, cid)
	if err != nil {
		return "", err
	}
	lines, _ := in.Docker.LogsTail(context.Background(), cid, 20, 0)
	text := strings.TrimSpace(strings.Join(lines, "\n"))
	if code != 0 {
		return "", fmt.Errorf("java -version exited with code %d: %.300s", code, text)
	}
	return text, nil
}

// ExtractTarGz unpacks a .tar.gz into dst (which must not exist). It is defensive about untrusted archives: a common
// top-level directory is stripped, entries cannot leave dst, only regular files, directories and in-tree links are
// created, setuid/setgid/sticky bits are dropped, and entry count and unpacked size are capped. bin/java must exist.
func ExtractTarGz(src, dst string, logf func(string)) (int64, error) {
	prefix, err := commonTopDir(src)
	if err != nil {
		return 0, err
	}
	f, err := os.Open(src)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return 0, fmt.Errorf("not a gzip archive: %w", err)
	}
	defer gz.Close()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return 0, err
	}
	tr := tar.NewReader(gz)
	var total int64
	entries := 0
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return 0, fmt.Errorf("corrupt archive: %w", err)
		}
		if h.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		if entries++; entries > maxJavaEntries {
			return 0, errors.New("the archive has too many entries")
		}
		rel, ok := cleanEntry(h.Name, prefix)
		if !ok {
			return 0, fmt.Errorf("unsafe path in archive: %q", h.Name)
		}
		if rel == "" {
			continue
		}
		p := filepath.Join(dst, filepath.FromSlash(rel))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(p, 0o755); err != nil {
				return 0, err
			}
		case tar.TypeReg:
			if h.Size < 0 || h.Size > maxJavaUnpacked-total {
				return 0, errors.New("the archive unpacks to more than the allowed maximum")
			}
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return 0, err
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755
			}
			w, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return 0, err
			}
			n, cerr := io.Copy(w, io.LimitReader(tr, h.Size))
			if e := w.Close(); cerr == nil {
				cerr = e
			}
			if cerr != nil {
				return 0, cerr
			}
			total += n
			_ = os.Chmod(p, mode) // umask must not strip the exec bit
		case tar.TypeSymlink:
			t := h.Linkname
			if t == "" || path.IsAbs(t) || strings.HasPrefix(path.Clean(path.Join(path.Dir(rel), t)), "..") {
				logf("skipped a link that points outside the runtime: " + rel)
				continue
			}
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return 0, err
			}
			if err := os.Symlink(t, p); err != nil && !errors.Is(err, os.ErrExist) {
				return 0, err
			}
		case tar.TypeLink:
			t, ok := cleanEntry(h.Linkname, prefix)
			if !ok || t == "" {
				logf("skipped a hard link that points outside the runtime: " + rel)
				continue
			}
			tp := filepath.Join(dst, filepath.FromSlash(t))
			if st, err := os.Lstat(tp); err != nil || !st.Mode().IsRegular() {
				logf("skipped a hard link to a missing file: " + rel)
				continue
			}
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return 0, err
			}
			if err := os.Link(tp, p); err != nil {
				return 0, err
			}
		default: // devices, fifos, ...
			logf("skipped an entry of an unsupported type: " + rel)
		}
	}
	if st, err := os.Stat(filepath.Join(dst, "bin", "java")); err != nil || !st.Mode().IsRegular() {
		return 0, errors.New("the archive has no bin/java; it is not a Java runtime")
	}
	return total, nil
}

// cleanEntry strips the common top directory and rejects anything that is not a plain relative path.
func cleanEntry(name, prefix string) (string, bool) {
	n := strings.TrimPrefix(name, "./")
	if n == "" || n == "." {
		return "", true
	}
	if strings.HasPrefix(n, "/") || strings.ContainsRune(n, 0) || strings.Contains(n, `\`) {
		return "", false
	}
	for _, seg := range strings.Split(strings.TrimSuffix(n, "/"), "/") {
		if seg == ".." {
			return "", false
		}
	}
	n = path.Clean(n)
	if prefix != "" {
		if n == prefix {
			return "", true // the stripped top directory itself
		}
		if !strings.HasPrefix(n, prefix+"/") {
			return "", false
		}
		n = strings.TrimPrefix(n, prefix+"/")
	}
	return n, true
}

// commonTopDir returns the single top-level directory every entry lives in, or "" when there is none.
func commonTopDir(src string) (string, error) {
	f, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return "", fmt.Errorf("not a gzip archive: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	top := ""
	n := 0
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", fmt.Errorf("corrupt archive: %w", err)
		}
		if h.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		name := strings.TrimPrefix(h.Name, "./")
		if name == "" || name == "." {
			continue
		}
		first, rest, found := strings.Cut(name, "/")
		if !found && h.Typeflag != tar.TypeDir { // a file at the top level: nothing to strip
			return "", nil
		}
		_ = rest
		if n == 0 {
			top = first
		} else if first != top {
			return "", nil
		}
		n++
	}
	return top, nil
}

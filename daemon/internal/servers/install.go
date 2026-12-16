package servers

import (
	"bufio"
	"context"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/xii69/enderite/daemon/internal/docker"
	"github.com/xii69/enderite/daemon/internal/jobs"
)

const (
	MaxJarBytes = 1 << 30 // 1 GiB
	userAgent   = "enderite-daemon (https://github.com/xii69/Enderite)"
)

// DefaultPluginHosts are the CDNs of the supported plugin repositories (Modrinth, Hangar, Spiget).
var DefaultPluginHosts = []string{"cdn.modrinth.com", "hangarcdn.papermc.io", "api.spiget.org", "cdn.spiget.org"}

var DefaultDownloadHosts = []string{
	"piston-data.mojang.com", "piston-meta.mojang.com", "launcher.mojang.com",
	"fill-data.papermc.io", "fill.papermc.io", "api.papermc.io", "hub.spigotmc.org",
	// Paper forks (Purpur publishes an MD5, Leaf a SHA-256)
	"api.purpurmc.org", "api.leafmc.one",
	// mod loader installers (Maven repositories; each jar is checked against the checksum the repository publishes)
	"maven.fabricmc.net", "maven.minecraftforge.net", "maven.neoforged.net",
}

type InstallRequest struct {
	Kind     string `json:"kind"` // "download" | "buildtools" | "installer" | "prepare"
	Image    string `json:"image"`
	URL      string `json:"url"`
	Algo     string `json:"algo"` // md5 (Purpur only) | sha1 | sha256 | "" (no upstream checksum available)
	Hash     string `json:"hash"`
	FileName string `json:"fileName"`
	// buildtools
	BuildToolsURL string `json:"buildToolsUrl"`
	Rev           string `json:"rev"`
	JDKImage      string `json:"jdkImage"`
	// installer: URL/Algo/Hash describe the installer jar; FileName is the file the server starts from afterwards
	InstallerArgs []string `json:"installerArgs"`
	// first-run files
	Eula       bool              `json:"eula"`
	Properties map[string]string `json:"properties"`
}

type Installer struct {
	Root         string
	Docker       *docker.Client
	Jobs         *jobs.Store
	AllowedHosts []string
	PluginHosts  []string // hosts plugin jars may be downloaded from (repository CDNs)
	ModpackHosts []string // hosts a Modrinth modpack may fetch its files from (default: DefaultModpackHosts)
	AllowHTTP    bool     // development only; production requires https
	// JavaBaseOverride points a vendor's API origin at another server (tests; only honoured together with AllowHTTP).
	JavaBaseOverride map[string]string
	HTTP             *http.Client
	User             string
}

func (in *Installer) hostAllowed(u *url.URL) error { return in.hostAllowedIn(u, in.AllowedHosts) }

func (in *Installer) hostAllowedIn(u *url.URL, hosts []string) error {
	if u.Scheme != "https" && !(in.AllowHTTP && u.Scheme == "http") {
		return fmt.Errorf("download URL must use https")
	}
	h := strings.ToLower(u.Hostname())
	for _, a := range hosts {
		if h == strings.ToLower(a) {
			return nil
		}
	}
	return fmt.Errorf("download host %q is not in the daemon's allowlist", h)
}

func (in *Installer) client(hosts []string) *http.Client {
	base := in.HTTP
	if base == nil {
		base = &http.Client{}
	}
	c := *base
	c.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if len(via) > 5 {
			return errors.New("too many redirects")
		}
		return in.hostAllowedIn(r.URL, hosts) // a redirect may not leave the allowlist
	}
	return &c
}

// Run executes an install request as a job. It is blocking; callers run it in a goroutine.
func (in *Installer) Run(ctx context.Context, jobID, serverID, serverDir string, req InstallRequest) {
	err := in.run(ctx, jobID, serverID, serverDir, req)
	in.Jobs.Finish(jobID, err)
}

func (in *Installer) run(ctx context.Context, jobID, serverID, dir string, req InstallRequest) error {
	if !imageRe.MatchString(req.Image) {
		return errors.New("invalid image")
	}
	name := req.FileName
	if name == "" {
		name = "server.jar"
	}
	if !ValidLaunchTarget(name) {
		return errors.New("invalid file name")
	}
	if err := checkDisk(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	if err := in.ensureImage(ctx, jobID, req.Image); err != nil {
		return err
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 5 })

	switch req.Kind {
	case "download":
		sum, verified, err := in.download(ctx, jobID, req.URL, req.Algo, req.Hash, filepath.Join(dir, name), 5, 90)
		if err != nil {
			return err
		}
		in.Jobs.Update(jobID, func(j *jobs.Job) { j.SHA256, j.Verified = sum, verified })
	case "buildtools":
		if err := in.buildTools(ctx, jobID, dir, name, req); err != nil {
			return err
		}
	case "installer":
		if err := in.runInstaller(ctx, jobID, dir, name, req); err != nil {
			return err
		}
	case "prepare": // image + first-run files only; the administrator uploads the jar afterwards
		in.Jobs.Logf(jobID, "Prepared server directory; waiting for a JAR upload")
	default:
		return fmt.Errorf("unknown install kind %q", req.Kind)
	}

	in.Jobs.Logf(jobID, "Writing first-run files")
	if err := WriteEula(dir, req.Eula); err != nil {
		return err
	}
	if len(req.Properties) > 0 {
		if err := MergeProperties(filepath.Join(dir, "server.properties"), req.Properties); err != nil {
			return err
		}
	}
	in.fixOwnership(dir)
	in.Jobs.Logf(jobID, "Install complete")
	return nil
}

func (in *Installer) ensureImage(ctx context.Context, jobID, image string) error {
	ok, err := in.Docker.ImageExists(ctx, image)
	if err != nil {
		return fmt.Errorf("docker: %w", err)
	}
	if ok {
		in.Jobs.Logf(jobID, "Image "+image+" present")
		return nil
	}
	in.Jobs.Logf(jobID, "Pulling image "+image)
	n := 0
	return in.Docker.PullImage(ctx, image, func(l string) {
		n++
		if n%10 == 0 { // keep the job log readable
			in.Jobs.Logf(jobID, "pull: "+l)
		}
	})
}

type progressReader struct {
	r        io.Reader
	h        []hash.Hash
	n, total int64
	onTick   func(n, total int64)
	last     time.Time
}

func (p *progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	for _, h := range p.h {
		h.Write(b[:n])
	}
	p.n += int64(n)
	if p.n > MaxJarBytes {
		return n, fmt.Errorf("download exceeds the %d byte limit", MaxJarBytes)
	}
	if time.Since(p.last) > 300*time.Millisecond {
		p.last = time.Now()
		p.onTick(p.n, p.total)
	}
	return n, err
}

// download fetches rawURL into dest, verifying the declared checksum before the file becomes visible.
// Returns the sha256 and whether it was verified against a publisher checksum.
func (in *Installer) download(ctx context.Context, jobID, rawURL, algo, want, dest string, p0, p1 int) (string, bool, error) {
	return in.downloadFrom(ctx, jobID, rawURL, algo, want, dest, p0, p1, in.AllowedHosts, true)
}

// downloadFrom is download with an explicit host allowlist and control over keeping a ".previous" copy.
func (in *Installer) downloadFrom(ctx context.Context, jobID, rawURL, algo, want, dest string, p0, p1 int, hosts []string, keepPrevious bool) (string, bool, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return "", false, errors.New("invalid download URL")
	}
	if err := in.hostAllowedIn(u, hosts); err != nil {
		return "", false, err
	}
	want = strings.ToLower(want)
	var primary hash.Hash
	switch algo {
	case "md5":
		primary = md5.New() // Purpur publishes nothing stronger; the download is over TLS, the check catches damage
	case "sha1":
		primary = sha1.New()
	case "sha256":
		primary = sha256.New()
	case "sha512":
		primary = sha512.New()
	case "":
		if want != "" {
			return "", false, errors.New("hash given without algo")
		}
	default:
		return "", false, fmt.Errorf("unsupported hash algorithm %q", algo)
	}
	if algo != "" {
		pattern := `^[0-9a-f]{40,128}$`
		if algo == "md5" {
			pattern = `^[0-9a-f]{32}$`
		}
		if !regexp.MustCompile(pattern).MatchString(want) {
			return "", false, errors.New("malformed expected hash")
		}
	}

	in.Jobs.Logf(jobID, "Downloading "+u.Host+u.Path)
	req, _ := http.NewRequestWithContext(ctx, "GET", rawURL, nil)
	req.Header.Set("User-Agent", userAgent)
	resp, err := in.client(hosts).Do(req)
	if err != nil {
		return "", false, fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", false, fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > MaxJarBytes {
		return "", false, errors.New("file is larger than the allowed maximum")
	}

	cd, err := openConfined(filepath.Dir(dest))
	if err != nil {
		return "", false, err
	}
	defer cd.Close()
	base := filepath.Base(dest)
	part := base + ".part"
	f, err := cd.create(part, 0o640)
	if err != nil {
		return "", false, err
	}
	sha := sha256.New()
	hs := []hash.Hash{sha}
	if primary != nil {
		hs = append(hs, primary)
	}
	pr := &progressReader{r: resp.Body, h: hs, total: resp.ContentLength, onTick: func(n, total int64) {
		if total > 0 {
			in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = p0 + int(float64(n)/float64(total)*float64(p1-p0)) })
		}
	}}
	_, cpErr := io.Copy(f, pr)
	closeErr := f.Close()
	if cpErr != nil || closeErr != nil {
		_ = cd.root.Remove(part)
		return "", false, fmt.Errorf("download failed: %w", errors.Join(cpErr, closeErr))
	}

	verified := false
	if primary != nil {
		got := hex.EncodeToString(primary.Sum(nil))
		if got != want {
			_ = cd.root.Remove(part)
			return "", false, fmt.Errorf("checksum mismatch: expected %s %s, got %s", algo, want, got)
		}
		verified = true
		in.Jobs.Logf(jobID, "Checksum verified ("+algo+")")
	} else {
		in.Jobs.Logf(jobID, "WARNING: upstream publishes no checksum for this file; integrity is not verified")
	}
	if err := checkJarMagic(cd.root, part); err != nil {
		_ = cd.root.Remove(part)
		return "", false, err
	}
	// Keep the previous jar so a failed update can be rolled back by hand.
	if keepPrevious && cd.exists(base) {
		_ = cd.rename(base, base+".previous")
	}
	if err := cd.rename(part, base); err != nil {
		_ = cd.root.Remove(part)
		return "", false, err
	}
	return hex.EncodeToString(sha.Sum(nil)), verified, nil
}

func checkJarMagic(root *os.Root, name string) error {
	f, err := root.Open(name)
	if err != nil {
		return err
	}
	defer f.Close()
	b := make([]byte, 4)
	if _, err := io.ReadFull(f, b); err != nil || string(b) != "PK\x03\x04" {
		return errors.New("downloaded file is not a valid JAR (ZIP) archive")
	}
	return nil
}

// buildTools compiles Spigot with BuildTools inside a throw-away container (root inside the container only,
// default-minus capability set, memory/CPU/PID limits, no host mounts besides the server directory).
func (in *Installer) buildTools(ctx context.Context, jobID, dir, jarName string, req InstallRequest) error {
	if !regexp.MustCompile(`^[0-9]+\.[0-9]+(\.[0-9]+)?$|^latest$`).MatchString(req.Rev) {
		return errors.New("invalid Spigot revision")
	}
	if !imageRe.MatchString(req.JDKImage) {
		return errors.New("invalid JDK image")
	}
	work, err := ensureSubdir(dir, ".buildtools")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	if _, _, err := in.download(ctx, jobID, req.BuildToolsURL, "", "", filepath.Join(work, "BuildTools.jar"), 5, 15); err != nil {
		return err
	}
	if err := in.ensureImage(ctx, jobID, req.JDKImage); err != nil {
		return err
	}
	uid := in.User
	script := fmt.Sprintf(`set -e
apt-get update -qq && apt-get install -y -qq git >/dev/null
cd /work
java -jar BuildTools.jar --rev %s --output-dir /work/out
cp /work/out/spigot-*.jar /data/%s
chown %s /data/%s`, req.Rev, jarName, uid, jarName)
	if err := in.runTool(ctx, jobID, req.JDKImage, []string{"sh", "-c", script}, "0:0", "", []string{work + ":/work:rw", dir + ":/data:rw"}, "BuildTools", "Running BuildTools for Spigot "+req.Rev+" (this can take 5-15 minutes)"); err != nil {
		return err
	}
	in.Jobs.Logf(jobID, "WARNING: Spigot is compiled locally from source; there is no upstream checksum to verify")
	return nil
}

// runTool runs a script in a throw-away container (root inside the container only, default-minus capability set,
// memory/CPU/PID limits, no host mounts besides the given binds) and surfaces the tail of its log while waiting.
func (in *Installer) runTool(ctx context.Context, jobID, image string, cmd []string, user, workdir string, binds []string, what, announce string) error {
	id := "enderite-build-" + strings.ReplaceAll(jobID, "/", "")
	cid, err := in.Docker.Create(ctx, id, map[string]any{
		"Image": image, "Cmd": cmd, "User": user, "WorkingDir": workdir, "Env": []string{"HOME=/tmp"},
		"Labels": map[string]string{"enderite.managed": "true", "enderite.buildtools": "true"},
		"HostConfig": map[string]any{
			"Binds":  binds,
			"Memory": int64(3) << 30, "MemorySwap": int64(3) << 30, "NanoCpus": int64(2_000_000_000), "PidsLimit": int64(2048),
			"CapDrop": []string{"ALL"}, "CapAdd": []string{"CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"},
			"SecurityOpt": []string{"no-new-privileges:true"},
		},
	})
	if err != nil {
		return err
	}
	defer in.Docker.Remove(context.Background(), cid, true)
	in.Jobs.Logf(jobID, announce)
	if err := in.Docker.Start(ctx, cid); err != nil {
		return err
	}
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(5 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if ls, err := in.Docker.LogsTail(context.Background(), cid, 1, 0); err == nil && len(ls) > 0 {
					in.Jobs.Logf(jobID, "build: "+ls[len(ls)-1])
				}
			}
		}
	}()
	code, werr := in.Docker.Wait(ctx, cid)
	close(done)
	if werr != nil {
		return werr
	}
	if code != 0 {
		tail, _ := in.Docker.LogsTail(context.Background(), cid, 15, 0)
		return fmt.Errorf("%s exited with code %d: %s", what, code, strings.Join(tail, " | "))
	}
	return nil
}

var installerArgRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$|^--?[A-Za-z][A-Za-z-]{0,30}$`)

// runInstaller runs a mod loader's own installer (Fabric, Forge, NeoForge) after its jar has been downloaded and
// checked against the checksum the repository publishes. launch is the file the server starts from; the install
// fails unless the installer produced it.
func (in *Installer) runInstaller(ctx context.Context, jobID, dir, launch string, req InstallRequest) error {
	if req.Hash == "" || (req.Algo != "sha1" && req.Algo != "sha256") {
		return errors.New("an installer is only run when its checksum is known")
	}
	if len(req.InstallerArgs) == 0 || len(req.InstallerArgs) > 12 {
		return errors.New("invalid installer arguments")
	}
	for _, a := range req.InstallerArgs {
		if !installerArgRe.MatchString(a) {
			return fmt.Errorf("installer argument %q is not allowed", a)
		}
	}
	image := req.JDKImage
	if image == "" {
		image = req.Image
	}
	if !imageRe.MatchString(image) {
		return errors.New("invalid image")
	}
	work, err := ensureSubdir(dir, ".installer")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	sum, verified, err := in.download(ctx, jobID, req.URL, req.Algo, req.Hash, filepath.Join(work, "installer.jar"), 5, 40)
	if err != nil {
		return err
	}
	if !verified {
		return errors.New("installer checksum was not verified")
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.SHA256, j.Verified = sum, verified })
	if err := in.ensureImage(ctx, jobID, image); err != nil {
		return err
	}
	// No shell: the JVM is started directly with the validated arguments. As root the daemon hands the result to the
	// container user afterwards (fixOwnership); otherwise the container simply runs as the daemon's own user.
	user := in.User
	if os.Geteuid() == 0 {
		user = "0:0"
	}
	cmd := append([]string{"java", "-jar", "/work/installer.jar"}, req.InstallerArgs...)
	if err := in.runTool(ctx, jobID, image, cmd, user, "/data", []string{work + ":/work:ro", dir + ":/data:rw"}, "The installer", "Running the installer (downloads libraries, can take a few minutes)"); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, filepath.FromSlash(launch))); err != nil {
		return fmt.Errorf("the installer finished but did not create %s", launch)
	}
	return nil
}

// fixOwnership hands the server directory to the container user when the daemon runs as root.
func (in *Installer) fixOwnership(dir string) { ChownTree(dir, in.User) }

// ─── first-run files ───

func WriteEula(dir string, accepted bool) error {
	if !accepted {
		return nil
	}
	return writeSmall(dir, "eula.txt", []byte("# Accepted by the administrator in the Enderite panel (https://aka.ms/MinecraftEULA)\neula=true\n"))
}

var propKeyRe = regexp.MustCompile(`^[a-z0-9][a-z0-9.\-]{0,63}$`)

// MergeProperties sets keys in a Java .properties file, preserving comments, order and unrelated keys.
func MergeProperties(path string, set map[string]string) error {
	for k, v := range set {
		if !propKeyRe.MatchString(k) || strings.ContainsAny(v, "\r\n") || len(v) > 1000 {
			return fmt.Errorf("invalid server property %q", k)
		}
	}
	cd, err := openConfined(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer cd.Close()
	name := filepath.Base(path)
	var lines []string
	if f, err := cd.root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0); err == nil {
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			lines = append(lines, sc.Text())
		}
		f.Close()
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	done := map[string]bool{}
	for i, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" || t[0] == '#' || t[0] == '!' {
			continue
		}
		k := strings.TrimSpace(strings.SplitN(t, "=", 2)[0])
		if v, ok := set[k]; ok {
			lines[i] = k + "=" + v
			done[k] = true
		}
	}
	keys := make([]string, 0, len(set))
	for k := range set {
		if !done[k] {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		lines = append(lines, k+"="+set[k])
	}
	return writeSmallIn(cd, name, []byte(strings.Join(lines, "\n")+"\n"))
}

// writeSmall writes a small file directly inside dir through an os.Root (links that leave dir are refused).
func writeSmall(dir, name string, data []byte) error {
	cd, err := openConfined(dir)
	if err != nil {
		return err
	}
	defer cd.Close()
	return writeSmallIn(cd, name, data)
}

func writeSmallIn(cd *confinedDir, name string, data []byte) error {
	f, err := cd.create(name, 0o640)
	if err != nil {
		return err
	}
	_, werr := f.Write(data)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr
}

// SaveUpload stores a streamed, signed upload as the server jar. The body is read fully, its hash is compared to
// the one covered by the request signature, and only then does the file replace the current jar.
func (in *Installer) SaveUpload(serverID, dir, name string, body interface {
	io.Reader
	Check() error
	Size() int64
}) (string, int64, error) {
	if !jarRe.MatchString(name) {
		return "", 0, errors.New("invalid file name")
	}
	if err := checkDisk(dir); err != nil {
		return "", 0, err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", 0, err
	}
	cd, err := openConfined(dir)
	if err != nil {
		return "", 0, err
	}
	defer cd.Close()
	part := name + ".part"
	f, err := cd.create(part, 0o640)
	if err != nil {
		return "", 0, err
	}
	sha := sha256.New()
	n, cpErr := io.Copy(io.MultiWriter(f, sha), io.LimitReader(body, MaxJarBytes+1))
	closeErr := f.Close()
	fail := func(e error) (string, int64, error) { _ = cd.root.Remove(part); return "", 0, e }
	if cpErr != nil || closeErr != nil {
		return fail(fmt.Errorf("upload failed: %w", errors.Join(cpErr, closeErr)))
	}
	if n > MaxJarBytes {
		return fail(errors.New("file is larger than the allowed maximum"))
	}
	if err := body.Check(); err != nil {
		return fail(err)
	}
	if err := checkJarMagic(cd.root, part); err != nil {
		return fail(err)
	}
	if cd.exists(name) {
		_ = cd.rename(name, name+".previous")
	}
	if err := cd.rename(part, name); err != nil {
		return fail(err)
	}
	ChownTree(dir, in.User)
	return hex.EncodeToString(sha.Sum(nil)), n, nil
}

// PluginRequest installs one plugin jar into <server>/plugins. The jar is verified against the repository's checksum
// when one is supplied; repositories that publish none (Spiget) yield an unverified install, reported as such.
type PluginRequest struct {
	URL      string `json:"url"`
	Algo     string `json:"algo"`
	Hash     string `json:"hash"`
	FileName string `json:"fileName"`
	// Dir is where the jar goes: "plugins" (default) or "mods" for Fabric, Forge and NeoForge.
	Dir string `json:"dir"`
}

var pluginNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+() -]{0,120}\.jar$`)

// ValidPluginName accepts plain jar file names only (no separators, no leading dot, no ".disabled" suffix games).
func ValidPluginName(n string) bool { return pluginNameRe.MatchString(n) && !strings.Contains(n, "..") }

// InstallPlugin runs as a job. An existing jar with the same name is replaced atomically; no ".previous" copy is
// kept inside plugins/ (the server would otherwise see two versions).
func (in *Installer) InstallPlugin(ctx context.Context, jobID, serverDir string, req PluginRequest) {
	in.Jobs.Finish(jobID, in.installPlugin(ctx, jobID, serverDir, req))
}

func (in *Installer) installPlugin(ctx context.Context, jobID, dir string, req PluginRequest) error {
	if !ValidPluginName(req.FileName) {
		return errors.New("invalid plugin file name")
	}
	sub := req.Dir
	if sub == "" {
		sub = "plugins"
	}
	if sub != "plugins" && sub != "mods" {
		return errors.New("invalid target directory")
	}
	if err := checkDisk(dir); err != nil {
		return err
	}
	pdir, err := ensureSubdir(dir, sub)
	if err != nil {
		return err
	}
	hosts := append(append([]string{}, in.PluginHosts...), in.AllowedHosts...)
	sum, verified, err := in.downloadFrom(ctx, jobID, req.URL, req.Algo, req.Hash, filepath.Join(pdir, req.FileName), 5, 95, hosts, false)
	if err != nil {
		return err
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.SHA256, j.Verified = sum, verified })
	in.fixOwnership(pdir)
	in.Jobs.Logf(jobID, "Installed into "+sub+"/")
	return nil
}

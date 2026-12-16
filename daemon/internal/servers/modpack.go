package servers

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/xii69/enderite/daemon/internal/jobs"
)

// ModpackHosts are the hosts a Modrinth modpack (.mrpack) may name for its files (the set the format allows).
var DefaultModpackHosts = []string{"cdn.modrinth.com", "github.com", "raw.githubusercontent.com", "gitlab.com"}

const (
	modpackManifest  = ".enderite-modpack.json"
	maxModpackFiles  = 2000
	maxModpackBytes  = int64(8) << 30
	maxOverrideBytes = int64(4) << 30
	maxOverrideFile  = int64(512) << 20
	maxOverrideCount = 50000
)

type ModpackRequest struct {
	URL       string `json:"url"`  // the .mrpack
	Algo      string `json:"algo"` // sha512 only: Modrinth publishes it for every file
	Hash      string `json:"hash"`
	MCVersion string `json:"mcVersion"` // what the server runs; the pack must match exactly
	Loader    string `json:"loader"`    // fabric | forge | neoforge
	ProjectID string `json:"projectId"`
	VersionID string `json:"versionId"`
}

// ModpackRecord is written to the server directory so a later install can remove exactly what this one placed.
type ModpackRecord struct {
	ProjectID   string   `json:"projectId"`
	VersionID   string   `json:"versionId"`
	Name        string   `json:"name"`
	VersionName string   `json:"versionName"`
	MCVersion   string   `json:"mcVersion"`
	Loader      string   `json:"loader"`
	Files       []string `json:"files"`
	InstalledAt string   `json:"installedAt"`
}

type mrIndex struct {
	FormatVersion int               `json:"formatVersion"`
	Game          string            `json:"game"`
	VersionID     string            `json:"versionId"`
	Name          string            `json:"name"`
	Files         []mrFile          `json:"files"`
	Dependencies  map[string]string `json:"dependencies"`
}

type mrFile struct {
	Path      string            `json:"path"`
	Hashes    map[string]string `json:"hashes"`
	Env       map[string]string `json:"env"`
	Downloads []string          `json:"downloads"`
	FileSize  int64             `json:"fileSize"`
}

var loaderDep = map[string]string{"fabric": "fabric-loader", "forge": "forge", "neoforge": "neoforge"}

// Where pack files may go. Everything else (the launcher, libraries, the EULA) belongs to Enderite.
var modpackRoots = map[string]bool{"mods": true, "config": true, "resourcepacks": true, "datapacks": true, "defaultconfigs": true, "kubejs": true, "scripts": true}

func cleanPackPath(p string) (string, error) {
	if p == "" || len(p) > 240 || strings.ContainsAny(p, "\\\x00") || strings.HasPrefix(p, "/") {
		return "", fmt.Errorf("unsafe path %q", p)
	}
	c := path.Clean(p)
	if c == "." || c == ".." || strings.HasPrefix(c, "../") || c != p {
		return "", fmt.Errorf("unsafe path %q", p)
	}
	return c, nil
}

// overridePathOK is looser than the file list (packs ship options, server.properties, ...) but never lets a pack
// replace what Enderite owns.
func overridePathOK(p string) bool {
	top := strings.SplitN(p, "/", 2)[0]
	if !strings.Contains(p, "/") && strings.HasSuffix(strings.ToLower(p), ".jar") {
		return false
	}
	switch strings.ToLower(top) {
	case "libraries", "eula.txt", "user_jvm_args.txt", modpackManifest, "server.jar", ".installer", ".modpack-staging":
		return false
	}
	return true
}

func (in *Installer) modpackHosts() []string {
	if len(in.ModpackHosts) > 0 {
		return in.ModpackHosts
	}
	return DefaultModpackHosts
}

// InstallModpack runs as a job. Everything is downloaded and checked in a staging directory first; the server
// directory is only touched once every file is in hand, so a failure leaves the server exactly as it was.
func (in *Installer) InstallModpack(ctx context.Context, jobID, serverDir string, req ModpackRequest) {
	in.Jobs.Finish(jobID, in.installModpack(ctx, jobID, serverDir, req))
}

func (in *Installer) installModpack(ctx context.Context, jobID, dir string, req ModpackRequest) error {
	dep, ok := loaderDep[req.Loader]
	if !ok {
		return errors.New("unsupported mod loader")
	}
	if !regexp.MustCompile(`^[0-9A-Za-z._+-]{1,40}$`).MatchString(req.MCVersion) {
		return errors.New("invalid Minecraft version")
	}
	if req.Algo != "sha512" || req.Hash == "" {
		return errors.New("a modpack is only installed when its sha512 is known")
	}
	if err := checkDisk(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	stage := filepath.Join(dir, ".modpack-staging")
	_ = os.RemoveAll(stage)
	if err := os.MkdirAll(filepath.Join(stage, "tree"), 0o750); err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	hosts := in.modpackHosts()

	packPath := filepath.Join(stage, "pack.mrpack")
	sum, _, err := in.downloadFrom(ctx, jobID, req.URL, req.Algo, req.Hash, packPath, 2, 12, hosts, false)
	if err != nil {
		return err
	}
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.SHA256, j.Verified = sum, true })

	zr, err := zip.OpenReader(packPath)
	if err != nil {
		return fmt.Errorf("the modpack is not a valid archive: %w", err)
	}
	defer zr.Close()
	if len(zr.File) > maxOverrideCount {
		return errors.New("the modpack contains too many entries")
	}
	var idxFile *zip.File
	for _, f := range zr.File {
		if f.Name == "modrinth.index.json" {
			idxFile = f
		}
	}
	if idxFile == nil {
		return errors.New("not a Modrinth modpack: modrinth.index.json is missing")
	}
	rc, err := idxFile.Open()
	if err != nil {
		return err
	}
	raw, err := io.ReadAll(io.LimitReader(rc, 8<<20))
	rc.Close()
	if err != nil {
		return err
	}
	var idx mrIndex
	if err := json.Unmarshal(raw, &idx); err != nil {
		return fmt.Errorf("modrinth.index.json is not valid: %w", err)
	}
	if idx.FormatVersion != 1 || idx.Game != "minecraft" {
		return fmt.Errorf("unsupported modpack format (formatVersion %d, game %q)", idx.FormatVersion, idx.Game)
	}
	if _, quilt := idx.Dependencies["quilt-loader"]; quilt {
		return errors.New("this modpack needs Quilt, which Enderite does not install; use a Fabric, Forge or NeoForge pack")
	}
	if mc := idx.Dependencies["minecraft"]; mc != req.MCVersion {
		return fmt.Errorf("the modpack is for Minecraft %q but this server runs %s", mc, req.MCVersion)
	}
	if _, has := idx.Dependencies[dep]; !has {
		return fmt.Errorf("the modpack does not target %s (it needs: %s)", req.Loader, strings.Join(depNames(idx.Dependencies), ", "))
	}

	// 1. the file list: validated completely before anything is downloaded
	type item struct {
		file mrFile
		path string
	}
	var todo []item
	seen := map[string]bool{}
	var total int64
	for _, f := range idx.Files {
		if f.Env["server"] == "unsupported" {
			continue
		}
		p, err := cleanPackPath(f.Path)
		if err != nil {
			return fmt.Errorf("the modpack lists %w", err)
		}
		if !modpackRoots[strings.SplitN(p, "/", 2)[0]] || !strings.Contains(p, "/") {
			return fmt.Errorf("the modpack wants to write %q, which is outside mods/, config/ and the other pack folders", p)
		}
		if seen[p] {
			return fmt.Errorf("the modpack lists %q twice", p)
		}
		seen[p] = true
		if h := strings.ToLower(f.Hashes["sha512"]); !regexp.MustCompile(`^[0-9a-f]{128}$`).MatchString(h) {
			return fmt.Errorf("%s has no sha512 checksum; refusing an unverifiable file", p)
		}
		if len(f.Downloads) == 0 {
			return fmt.Errorf("%s has no download URL", p)
		}
		if f.FileSize < 0 || f.FileSize > MaxJarBytes {
			return fmt.Errorf("%s is larger than the allowed maximum", p)
		}
		total += f.FileSize
		todo = append(todo, item{f, p})
	}
	if len(todo) > maxModpackFiles || total > maxModpackBytes {
		return fmt.Errorf("the modpack is too large (%d files, %d MiB)", len(todo), total>>20)
	}

	// 2. download and verify every file into staging
	var placed []string
	for i, it := range todo {
		dest := filepath.Join(stage, "tree", filepath.FromSlash(it.path))
		if err := os.MkdirAll(filepath.Dir(dest), 0o750); err != nil {
			return err
		}
		var last error
		for _, u := range it.file.Downloads {
			if _, _, last = in.downloadFrom(ctx, jobID, u, "sha512", strings.ToLower(it.file.Hashes["sha512"]), dest, 12+i*68/len(todo), 12+(i+1)*68/len(todo), hosts, false); last == nil {
				break
			}
		}
		if last != nil {
			return fmt.Errorf("%s: %w", it.path, last)
		}
		placed = append(placed, it.path)
	}

	// 3. overrides: client-and-server first, then server-only on top
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 82 })
	var budget = maxOverrideBytes
	for _, prefix := range []string{"overrides/", "server-overrides/"} {
		for _, f := range zr.File {
			if !strings.HasPrefix(f.Name, prefix) || f.Name == prefix {
				continue
			}
			rel := strings.TrimPrefix(f.Name, prefix)
			isDir := strings.HasSuffix(rel, "/")
			p, err := cleanPackPath(strings.TrimSuffix(rel, "/"))
			if err != nil {
				return fmt.Errorf("the modpack contains %w", err)
			}
			if f.Mode()&os.ModeSymlink != 0 {
				return fmt.Errorf("the modpack contains a link (%s); refusing it", p)
			}
			if !overridePathOK(p) {
				return fmt.Errorf("the modpack wants to replace %q, which Enderite manages", p)
			}
			dest := filepath.Join(stage, "tree", filepath.FromSlash(p))
			if isDir {
				if err := os.MkdirAll(dest, 0o750); err != nil {
					return err
				}
				continue
			}
			if int64(f.UncompressedSize64) > maxOverrideFile {
				return fmt.Errorf("%s is larger than the allowed maximum", p)
			}
			if err := os.MkdirAll(filepath.Dir(dest), 0o750); err != nil {
				return err
			}
			n, err := extractLimited(f, dest, maxOverrideFile)
			if err != nil {
				return fmt.Errorf("%s: %w", p, err)
			}
			if budget -= n; budget < 0 {
				return errors.New("the modpack's extra files are too large when unpacked")
			}
			if !seen[p] {
				seen[p] = true
				placed = append(placed, p)
			}
		}
	}

	// 4. only now touch the server: remove what a previous pack placed, then move the new files in (inside an os.Root,
	// so a link planted in the server directory cannot redirect a write)
	in.Jobs.Update(jobID, func(j *jobs.Job) { j.Progress = 90 })
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	if b, err := fsReadRoot(root, modpackManifest); err == nil {
		var old ModpackRecord
		if json.Unmarshal(b, &old) == nil {
			removed := 0
			for _, p := range old.Files {
				if c, err := cleanPackPath(p); err == nil && overridePathOK(c) {
					if root.Remove(c) == nil {
						removed++
					}
				}
			}
			in.Jobs.Logf(jobID, "Removed "+strconv.Itoa(removed)+" files from the previous pack")
		}
	}
	walkErr := filepath.WalkDir(filepath.Join(stage, "tree"), func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(filepath.Join(stage, "tree"), p)
		return moveIntoRoot(root, p, filepath.ToSlash(rel))
	})
	if walkErr != nil {
		return walkErr
	}
	rec := ModpackRecord{ProjectID: req.ProjectID, VersionID: req.VersionID, Name: idx.Name, VersionName: idx.VersionID, MCVersion: req.MCVersion, Loader: req.Loader, Files: placed, InstalledAt: time.Now().UTC().Format(time.RFC3339)}
	b, _ := json.Marshal(rec)
	f, err := root.OpenFile(modpackManifest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	_, werr := f.Write(b)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		return werr
	}
	in.fixOwnership(dir)
	in.Jobs.Logf(jobID, fmt.Sprintf("Modpack installed: %d files", len(placed)))
	return nil
}

func depNames(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		if k != "minecraft" {
			out = append(out, k)
		}
	}
	return out
}

func extractLimited(f *zip.File, dest string, max int64) (int64, error) {
	rc, err := f.Open()
	if err != nil {
		return 0, err
	}
	defer rc.Close()
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, io.LimitReader(rc, max+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > max {
		err = errors.New("larger than the allowed maximum when unpacked")
	}
	return n, err
}

func fsReadRoot(root *os.Root, name string) ([]byte, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, 8<<20))
}

// moveIntoRoot copies a staged file to rel inside root, creating folders one component at a time.
func moveIntoRoot(root *os.Root, src, rel string) error {
	cur := ""
	parts := strings.Split(rel, "/")
	for _, part := range parts[:len(parts)-1] {
		cur = path.Join(cur, part)
		if err := root.Mkdir(cur, 0o750); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	// The server is stopped and os.Root has no Rename in this Go version, so write in place; a failed copy is removed.
	out, err := root.OpenFile(rel, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	_, cerr := io.Copy(out, in)
	if e := out.Close(); cerr == nil {
		cerr = e
	}
	if cerr != nil {
		_ = root.Remove(rel)
		return cerr
	}
	return nil
}

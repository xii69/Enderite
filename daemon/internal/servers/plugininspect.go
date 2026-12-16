package servers

import (
	"archive/zip"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// MaxInspectJars is how many jars one inspect call looks at; MaxInspectBytes the largest jar it reads.
const (
	MaxInspectJars  = 300
	maxMetaBytes    = 256 << 10
	MaxInspectBytes = 512 << 20
)

// JarMeta is what a plugin or mod says about itself. Only fields the jar actually contains are filled in.
type JarMeta struct {
	Kind    string   `json:"kind"` // bukkit | paper | bungee | velocity | fabric | quilt | forge | neoforge
	ID      string   `json:"id,omitempty"`
	Name    string   `json:"name,omitempty"`
	Version string   `json:"version,omitempty"`
	Website string   `json:"website,omitempty"`
	Authors []string `json:"authors,omitempty"`
	Main    string   `json:"main,omitempty"`
}

// JarInfo is the answer for one jar: its checksums (what repositories identify files by) and its own description.
type JarInfo struct {
	File   string   `json:"file"`
	Size   int64    `json:"size"`
	SHA1   string   `json:"sha1,omitempty"`
	SHA256 string   `json:"sha256,omitempty"`
	SHA512 string   `json:"sha512,omitempty"`
	Meta   *JarMeta `json:"meta,omitempty"`
	Error  string   `json:"error,omitempty"`
}

var inspectNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+() -]{0,127}\.jar(\.disabled)?$`)

// ValidInspectName reports whether a file name may be inspected (a jar, enabled or disabled, directly in the folder).
func ValidInspectName(n string) bool {
	return inspectNameRe.MatchString(n) && !strings.Contains(n, "..")
}

// InspectJars hashes and describes jars in plugins/ or mods/ of a server. A jar that cannot be read gets an Error and
// the others are still answered; nothing is ever written.
func (m *Manager) InspectJars(id, dir string, files []string) ([]JarInfo, error) {
	if dir != "plugins" && dir != "mods" {
		return nil, fmt.Errorf("%w: dir must be plugins or mods", ErrInvalidPath)
	}
	if len(files) > MaxInspectJars {
		return nil, fmt.Errorf("%w: at most %d files at once", ErrTooLarge, MaxInspectJars)
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	out := make([]JarInfo, 0, len(files))
	for _, name := range files {
		info := JarInfo{File: name}
		if !ValidInspectName(name) {
			info.Error = "invalid file name"
			out = append(out, info)
			continue
		}
		f, err := openRegular(root, dir+"/"+name)
		if err != nil {
			info.Error = "cannot be opened"
			out = append(out, info)
			continue
		}
		st, err := f.Stat()
		switch {
		case err != nil || !st.Mode().IsRegular():
			info.Error = "not a regular file"
		case st.Size() > MaxInspectBytes:
			info.Size = st.Size()
			info.Error = "larger than the inspection limit"
		default:
			info.Size = st.Size()
			h1, h256, h512 := sha1.New(), sha256.New(), sha512.New()
			if _, err := io.Copy(io.MultiWriter(h1, h256, h512), io.NewSectionReader(f, 0, st.Size())); err != nil {
				info.Error = "cannot be read"
				break
			}
			info.SHA1, info.SHA256, info.SHA512 = hex.EncodeToString(h1.Sum(nil)), hex.EncodeToString(h256.Sum(nil)), hex.EncodeToString(h512.Sum(nil))
			if zr, err := zip.NewReader(f, st.Size()); err == nil {
				info.Meta = jarMeta(zr)
			}
		}
		f.Close()
		out = append(out, info)
	}
	return out, nil
}

func zipText(zr *zip.Reader, name string) (string, bool) {
	for _, e := range zr.File {
		if e.Name != name || e.FileInfo().IsDir() {
			continue
		}
		rc, err := e.Open()
		if err != nil {
			return "", false
		}
		defer rc.Close()
		b, err := io.ReadAll(io.LimitReader(rc, maxMetaBytes))
		if err != nil {
			return "", false
		}
		return string(b), true
	}
	return "", false
}

// jarMeta reads the descriptor a plugin or mod carries. The order matters: a Paper plugin that also ships a
// plugin.yml is described by paper-plugin.yml first, a Fabric mod by fabric.mod.json, and so on.
func jarMeta(zr *zip.Reader) *JarMeta {
	if t, ok := zipText(zr, "fabric.mod.json"); ok {
		var j struct {
			ID, Name, Version, Description string
			Authors                        []json.RawMessage
			Contact                        map[string]string
		}
		if json.Unmarshal([]byte(t), &j) == nil && (j.ID != "" || j.Name != "") {
			m := &JarMeta{Kind: "fabric", ID: j.ID, Name: j.Name, Version: j.Version, Website: j.Contact["homepage"]}
			for _, a := range j.Authors {
				var s string
				var o struct{ Name string }
				if json.Unmarshal(a, &s) == nil && s != "" {
					m.Authors = append(m.Authors, s)
				} else if json.Unmarshal(a, &o) == nil && o.Name != "" {
					m.Authors = append(m.Authors, o.Name)
				}
			}
			return m
		}
	}
	if t, ok := zipText(zr, "quilt.mod.json"); ok {
		var j struct {
			QuiltLoader struct {
				ID       string `json:"id"`
				Version  string `json:"version"`
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
			} `json:"quilt_loader"`
		}
		if json.Unmarshal([]byte(t), &j) == nil && j.QuiltLoader.ID != "" {
			return &JarMeta{Kind: "quilt", ID: j.QuiltLoader.ID, Name: j.QuiltLoader.Metadata.Name, Version: j.QuiltLoader.Version}
		}
	}
	if t, ok := zipText(zr, "velocity-plugin.json"); ok {
		var j struct {
			ID, Name, Version, URL, Main string
			Authors                      []string
		}
		if json.Unmarshal([]byte(t), &j) == nil && j.ID != "" {
			return &JarMeta{Kind: "velocity", ID: j.ID, Name: j.Name, Version: j.Version, Website: j.URL, Authors: j.Authors, Main: j.Main}
		}
	}
	for _, c := range []struct{ file, kind string }{{"paper-plugin.yml", "paper"}, {"plugin.yml", "bukkit"}, {"bungee.yml", "bungee"}} {
		if t, ok := zipText(zr, c.file); ok {
			if m := yamlMeta(t, c.kind); m != nil {
				return m
			}
		}
	}
	for _, c := range []struct{ file, kind string }{{"META-INF/neoforge.mods.toml", "neoforge"}, {"META-INF/mods.toml", "forge"}} {
		if t, ok := zipText(zr, c.file); ok {
			if m := tomlMeta(t, c.kind); m != nil {
				return m
			}
		}
	}
	return nil
}

var topKey = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*?)\s*$`)

func unquote(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.Index(s, " #"); i >= 0 && !strings.HasPrefix(s, "\"") && !strings.HasPrefix(s, "'") {
		s = strings.TrimSpace(s[:i])
	}
	if len(s) >= 2 && (s[0] == '"' && s[len(s)-1] == '"' || s[0] == '\'' && s[len(s)-1] == '\'') {
		return s[1 : len(s)-1]
	}
	return s
}

// yamlMeta reads the few top-level scalars of a plugin.yml without a YAML parser (the daemon has no dependencies).
// Anything it is not sure of it leaves out.
func yamlMeta(text, kind string) *JarMeta {
	m := &JarMeta{Kind: kind}
	lines := strings.Split(text, "\n")
	for i := 0; i < len(lines); i++ {
		k := topKey.FindStringSubmatch(strings.TrimRight(lines[i], "\r"))
		if k == nil {
			continue
		}
		v := unquote(k[2])
		switch k[1] {
		case "name":
			m.Name = v
		case "version":
			m.Version = v
		case "main":
			m.Main = v
		case "website", "url":
			m.Website = v
		case "author":
			if v != "" {
				m.Authors = append(m.Authors, v)
			}
		case "authors":
			if strings.HasPrefix(v, "[") && strings.HasSuffix(v, "]") {
				for _, a := range strings.Split(v[1:len(v)-1], ",") {
					if a = unquote(a); a != "" {
						m.Authors = append(m.Authors, a)
					}
				}
			} else {
				for j := i + 1; j < len(lines); j++ {
					t := strings.TrimSpace(lines[j])
					if !strings.HasPrefix(t, "- ") {
						break
					}
					m.Authors = append(m.Authors, unquote(t[2:]))
				}
			}
		}
	}
	if m.Name == "" && m.Main == "" {
		return nil
	}
	return m
}

var tomlKey = regexp.MustCompile(`^\s*(modId|version|displayName|displayURL|authors)\s*=\s*"([^"]*)"`)

// tomlMeta reads the first [[mods]] entry of a mods.toml. "${file.jarVersion}" style placeholders are not versions, so they are dropped.
func tomlMeta(text, kind string) *JarMeta {
	m := &JarMeta{Kind: kind}
	inMods := false
	for _, line := range strings.Split(text, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "[[") {
			if inMods && m.ID != "" {
				break
			}
			inMods = t == "[[mods]]"
			continue
		}
		k := tomlKey.FindStringSubmatch(line)
		if k == nil {
			continue
		}
		switch k[1] {
		case "modId":
			if inMods {
				m.ID = k[2]
			}
		case "version":
			if inMods && !strings.Contains(k[2], "${") {
				m.Version = k[2]
			}
		case "displayName":
			if inMods {
				m.Name = k[2]
			}
		case "displayURL":
			if inMods {
				m.Website = k[2]
			}
		case "authors":
			if !inMods {
				m.Authors = []string{k[2]}
			}
		}
	}
	if m.ID == "" {
		return nil
	}
	return m
}

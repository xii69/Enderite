// Package selfupdate verifies signed release manifests and lets the daemon replace its own binary safely.
//
// Trust: a manifest (JSON) is signed with an Ed25519 key; the daemon only trusts public keys found in its own
// key directory. The manifest lists the SHA-256 and size of the daemon binary for each architecture, so a binary is
// accepted only if (1) the manifest signature verifies, (2) the binary matches the manifest entry for this
// architecture and (3) the version is newer than the running one (no downgrades).
//
// Safety: the new binary is staged next to the executable and swapped in at the next start. A swapped-in binary
// must call Confirm() after it has served for a while; if it restarts before that (crash loop) the previous
// binary is put back automatically.
package selfupdate

import (
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type File struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

type Manifest struct {
	Version   string          `json:"version"`
	Channel   string          `json:"channel"`
	CreatedAt string          `json:"createdAt"`
	Source    File            `json:"source"`
	Daemon    map[string]File `json:"daemon"` // key: GOARCH (amd64, arm64)
}

// LoadKeys reads every *.pub file (PEM, PKIX Ed25519) in dir.
func LoadKeys(dir string) ([]ed25519.PublicKey, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var keys []ed25519.PublicKey
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".pub") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		blk, _ := pem.Decode(b)
		if blk == nil {
			return nil, fmt.Errorf("%s: not PEM", e.Name())
		}
		pk, err := x509.ParsePKIXPublicKey(blk.Bytes)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", e.Name(), err)
		}
		ek, ok := pk.(ed25519.PublicKey)
		if !ok {
			return nil, fmt.Errorf("%s: not an Ed25519 key", e.Name())
		}
		keys = append(keys, ek)
	}
	return keys, nil
}

// VerifyManifest checks the detached signature (base64 of the raw 64-byte Ed25519 signature) and parses the manifest.
func VerifyManifest(raw []byte, sigB64 string, keys []ed25519.PublicKey) (*Manifest, error) {
	if len(keys) == 0 {
		return nil, errors.New("no release keys are installed on this node")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(sigB64))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return nil, errors.New("malformed manifest signature")
	}
	ok := false
	for _, k := range keys {
		if ed25519.Verify(k, raw, sig) {
			ok = true
			break
		}
	}
	if !ok {
		return nil, errors.New("manifest signature does not verify against any trusted release key")
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("manifest: %w", err)
	}
	if _, ok := parseSemver(m.Version); !ok {
		return nil, fmt.Errorf("manifest version %q is not a semantic version", m.Version)
	}
	return &m, nil
}

func parseSemver(v string) ([3]int, bool) {
	var out [3]int
	v = strings.TrimPrefix(v, "v")
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		v = v[:i]
	}
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// CompareSemver compares major.minor.patch (pre-release suffixes are ignored, except that "1.0.0-dev" < "1.0.0").
func CompareSemver(a, b string) int {
	pa, oka := parseSemver(a)
	pb, okb := parseSemver(b)
	if !oka || !okb {
		return 0
	}
	for i := 0; i < 3; i++ {
		if pa[i] != pb[i] {
			if pa[i] < pb[i] {
				return -1
			}
			return 1
		}
	}
	da, db := strings.Contains(a, "-"), strings.Contains(b, "-")
	switch {
	case da && !db:
		return -1
	case !da && db:
		return 1
	}
	return 0
}

type State struct {
	Status string `json:"status"` // staged | trying | confirmed | rolled_back
	From   string `json:"from"`
	To     string `json:"to"`
	Boots  int    `json:"boots"`
	At     string `json:"at"`
}

type Updater struct {
	Exe     string
	Keys    []ed25519.PublicKey
	Version string // running version
	Arch    string
	Now     func() time.Time
}

func (u *Updater) statePath() string { return u.Exe + ".update.json" }
func (u *Updater) now() time.Time {
	if u.Now != nil {
		return u.Now()
	}
	return time.Now()
}

func (u *Updater) ReadState() (State, bool) {
	var s State
	b, err := os.ReadFile(u.statePath())
	if err != nil || json.Unmarshal(b, &s) != nil {
		return s, false
	}
	return s, true
}

func (u *Updater) writeState(s State) error {
	s.At = u.now().UTC().Format(time.RFC3339)
	b, _ := json.Marshal(s)
	tmp := u.statePath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, u.statePath())
}

// Stage verifies manifest + binary and leaves the binary at Exe+".new". Nothing is replaced yet.
func (u *Updater) Stage(manifestRaw []byte, sigB64 string, body io.Reader) (*Manifest, error) {
	m, err := VerifyManifest(manifestRaw, sigB64, u.Keys)
	if err != nil {
		return nil, err
	}
	if CompareSemver(m.Version, u.Version) <= 0 {
		return nil, fmt.Errorf("version %s is not newer than the running %s (downgrades are refused)", m.Version, u.Version)
	}
	f, ok := m.Daemon[u.Arch]
	if !ok || f.SHA256 == "" || f.Size <= 0 {
		return nil, fmt.Errorf("the manifest has no daemon binary for %s", u.Arch)
	}
	if f.Size > 200<<20 {
		return nil, errors.New("declared binary size is implausible")
	}
	tmp := u.Exe + ".new.tmp"
	out, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o755)
	if err != nil {
		return nil, fmt.Errorf("cannot write next to the daemon binary (is self-update set up for this node?): %w", err)
	}
	defer os.Remove(tmp)
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, h), io.LimitReader(body, f.Size+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return nil, err
	}
	if n != f.Size {
		return nil, fmt.Errorf("binary is %d bytes, the signed manifest says %d", n, f.Size)
	}
	if hex.EncodeToString(h.Sum(nil)) != strings.ToLower(f.SHA256) {
		return nil, errors.New("binary does not match the sha256 in the signed manifest")
	}
	if err := os.Rename(tmp, u.Exe+".new"); err != nil {
		return nil, err
	}
	if err := u.writeState(State{Status: "staged", From: u.Version, To: m.Version}); err != nil {
		return nil, err
	}
	return m, nil
}

// StartupCheck must run first thing in main. It returns "swapped" or "rolled_back" when the executable on disk changed
// and the caller has to re-exec itself; "" otherwise.
func (u *Updater) StartupCheck() (string, error) {
	s, ok := u.ReadState()
	if !ok {
		return "", nil
	}
	switch s.Status {
	case "staged":
		if _, err := os.Stat(u.Exe + ".new"); err != nil {
			return "", nil
		}
		_ = os.Remove(u.Exe + ".prev")
		if err := os.Rename(u.Exe, u.Exe+".prev"); err != nil {
			return "", err
		}
		if err := os.Rename(u.Exe+".new", u.Exe); err != nil {
			_ = os.Rename(u.Exe+".prev", u.Exe)
			return "", err
		}
		s.Status, s.Boots = "trying", 0
		return "swapped", u.writeState(s)
	case "trying":
		s.Boots++
		if s.Boots > 1 {
			// the new binary restarted before it confirmed: put the old one back
			if err := os.Rename(u.Exe+".prev", u.Exe); err != nil {
				return "", fmt.Errorf("rollback failed: %w", err)
			}
			s.Status = "rolled_back"
			return "rolled_back", u.writeState(s)
		}
		return "", u.writeState(s)
	}
	return "", nil
}

// Confirm marks a swapped-in binary as good. Call it after the daemon has served healthily for a while.
func (u *Updater) Confirm() error {
	s, ok := u.ReadState()
	if !ok || s.Status != "trying" {
		return nil
	}
	s.Status = "confirmed"
	return u.writeState(s)
}

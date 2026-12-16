package servers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

// EnsureResult reports what Ensure did beyond creating the container.
type EnsureResult struct {
	Fonts   bool   // the container runs on an image with fontconfig and fonts
	Warning string // why Fonts was requested but not delivered (the container still uses the plain image)
}

// FontsInstallScript installs fontconfig, FreeType and a base font into an image, using whichever package manager it has.
// The stock Java images ship none of them, so plugins that draw with java.awt (map and GUI plugins) fail with
// "Fontconfig head is null". The root file system of a server container is read-only, so this must happen in the image.
// Tests replace it.
var FontsInstallScript = `set -e
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends fontconfig fonts-dejavu-core libfreetype6 && rm -rf /var/lib/apt/lists/*
elif command -v apk >/dev/null 2>&1; then
  apk add --no-cache fontconfig ttf-dejavu freetype
elif command -v microdnf >/dev/null 2>&1; then
  microdnf install -y fontconfig dejavu-sans-fonts freetype && microdnf clean all
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y fontconfig dejavu-sans-fonts freetype && dnf clean all
else
  echo "no supported package manager in this image" >&2; exit 1
fi`

const fontsBuildTimeout = 5 * time.Minute

var fontsMu sync.Mutex

// fontsRetry is how long a failed build (typically: no network on the node) is not retried, so every server start does not
// wait for the package manager to time out again.
const fontsRetry = 30 * time.Minute

type fontsFailure struct {
	at  time.Time
	err error
}

var fontsFailed = map[string]fontsFailure{}

// fontsTag is the name of the derived image for a base image. It depends on the install script, so a changed script
// builds a new image instead of reusing a stale one.
func fontsTag(base string) string {
	h := sha256.Sum256([]byte(base + "\n" + FontsInstallScript))
	return "enderite-java-fonts:" + hex.EncodeToString(h[:6])
}

// fontsImage returns the image to run: the base image plus fonts, built on first use (needs the node's package
// repositories to be reachable). Builds are serialised, so several servers starting together build it once.
func (m *Manager) fontsImage(ctx context.Context, base string) (string, error) {
	tag := fontsTag(base)
	fontsMu.Lock()
	defer fontsMu.Unlock()
	if ok, err := m.Docker.ImageExists(ctx, tag); err == nil && ok {
		return tag, nil
	}
	if f, ok := fontsFailed[tag]; ok && time.Since(f.at) < fontsRetry {
		return "", f.err
	}
	script, _ := json.Marshal(FontsInstallScript)
	// USER 0, not "root": a numeric id works in images without /etc/passwd as well.
	dockerfile := fmt.Sprintf("FROM %s\nUSER 0\nRUN [\"sh\",\"-c\",%s]\nLABEL enderite.fonts=1 enderite.base=%q\n", base, script, base)
	bctx, cancel := context.WithTimeout(ctx, fontsBuildTimeout)
	defer cancel()
	if err := m.Docker.BuildImage(bctx, tag, dockerfile); err != nil {
		fontsFailed[tag] = fontsFailure{time.Now(), err}
		return "", err
	}
	delete(fontsFailed, tag)
	return tag, nil
}

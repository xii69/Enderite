#!/usr/bin/env bash
# Builds and signs an Enderite release (run by the maintainer, not on servers).
#   scripts/release.sh keygen [DIR]                      # Ed25519 key pair: DIR/enderite-release.key (private, keep offline) and .pub
#   scripts/release.sh build VERSION --key PRIVATE_KEY [--out DIR]
# `build` writes, into DIR (default dist/release/VERSION):
#   enderite-VERSION.tar.gz            release bundle: committed source + compiled API/panel + both daemon binaries (nothing is compiled on servers)
#   enderite-daemon-linux-amd64/arm64  static daemon binaries (self-updating remote nodes download these)
#   manifest.json + manifest.json.sig  versions, sizes and sha256 of all of the above; signature = Ed25519 over the exact manifest bytes
# VERSION must equal "version" in apps/api/package.json (bump it and commit first); servers refuse anything that is not newer.
# Publish the files at the URL servers have in ENDERITE_UPDATE_URL (e.g. a GitHub release's download directory).
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
die() { echo "error: $*" >&2; exit 1; }
for t in openssl jq git go tar sha256sum base64 mktemp; do command -v "$t" >/dev/null 2>&1 || die "$t is required"; done
cmd="${1:-}"; shift || true
case "$cmd" in
  keygen)
    dir="${1:-$HOME/.enderite-release}"; mkdir -p "$dir"; chmod 0700 "$dir"
    [[ ! -e "$dir/enderite-release.key" ]] || die "$dir/enderite-release.key already exists; refusing to overwrite a signing key"
    umask 077; openssl genpkey -algorithm ed25519 -out "$dir/enderite-release.key"
    openssl pkey -in "$dir/enderite-release.key" -pubout -out "$dir/enderite-release.pub"; chmod 0644 "$dir/enderite-release.pub"
    echo "Private key (keep it offline, never commit it): $dir/enderite-release.key"
    echo "Public key: $dir/enderite-release.pub"
    echo "Commit the public key as deploy/release-keys/enderite-release.pub so installers trust it."
    ;;
  build)
    V="${1:-}"; shift || true; KEY=""; OUT=""
    while [[ $# -gt 0 ]]; do case "$1" in --key) KEY="$2"; shift 2;; --out) OUT="$2"; shift 2;; *) die "unknown option $1";; esac; done
    [[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "VERSION must look like 1.2.3"
    [[ -n "$KEY" && -f "$KEY" ]] || die "--key PRIVATE_KEY is required"
    [[ "$(jq -r .version "$HERE/apps/api/package.json")" == "$V" ]] || die "apps/api/package.json says $(jq -r .version "$HERE/apps/api/package.json"); set it to $V and commit"
    [[ -z "$(git -C "$HERE" status --porcelain --untracked-files=no)" ]] || die "the working tree has uncommitted changes; a release is built from the committed HEAD only"
    OUT="${OUT:-$HERE/dist/release/$V}"; mkdir -p "$OUT"
    for arch in amd64 arm64; do
      (cd "$HERE/daemon" && CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath -ldflags "-s -w -X main.version=$V" -o "$OUT/enderite-daemon-linux-$arch" ./cmd/enderite-daemon)
    done
    # The archive is a *bundle*: the committed source plus the compiled API, panel, shared package and both daemon binaries,
    # so servers compile nothing (scripts/install.sh detects the PREBUILT marker). Built once, here, from the committed HEAD.
    command -v pnpm >/dev/null 2>&1 || die "pnpm is required to build the bundle"
    B="$(mktemp -d)"; trap 'rm -rf "${B:?}"' EXIT
    git -C "$HERE" archive --format=tar --prefix="enderite-$V/" HEAD | tar -x -C "$B"
    SRC="$B/enderite-$V"
    ( cd "$SRC" && export CI=true NEXT_TELEMETRY_DISABLED=1
      pnpm install --frozen-lockfile >"$B/build.log" 2>&1 || { tail -n 20 "$B/build.log" >&2; die "pnpm install failed"; }
      DATABASE_URL="postgresql://build:build@localhost:5432/build" API_URL="http://enderite-api.placeholder.invalid" pnpm -r build >>"$B/build.log" 2>&1 || { tail -n 30 "$B/build.log" >&2; die "the build failed"; } )
    [[ -f "$SRC/apps/api/dist/main.js" && -f "$SRC/apps/panel/.next/BUILD_ID" && -f "$SRC/packages/shared/dist/index.js" ]] || die "the build did not produce the expected output"
    grep -q "enderite-api.placeholder.invalid" "$SRC/apps/panel/.next/routes-manifest.json" || die "the API placeholder is missing from the panel build (installer could not repoint it)"
    rm -rf "$SRC/apps/panel/.next/cache"; find "$SRC" -name node_modules -type d -prune -exec rm -rf {} + ; find "$SRC" -name '*.tsbuildinfo' -delete
    mkdir -p "$SRC/dist"; for arch in amd64 arm64; do cp "$OUT/enderite-daemon-linux-$arch" "$SRC/dist/"; done
    echo "$V" > "$SRC/PREBUILT"
    tar -C "$B" --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git -C "$HERE" log -1 --format=%ct)" -cf - "enderite-$V" | gzip -n > "$OUT/enderite-$V.tar.gz"
    fj() { jq -n --arg n "$(basename "$1")" --arg s "$(sha256sum "$1" | cut -d' ' -f1)" --argjson z "$(stat -c %s "$1")" '{name:$n,sha256:$s,size:$z}'; }
    jq -nc --arg v "$V" --arg t "$(date -u +%FT%TZ)" --argjson src "$(fj "$OUT/enderite-$V.tar.gz")" --argjson a "$(fj "$OUT/enderite-daemon-linux-amd64")" --argjson b "$(fj "$OUT/enderite-daemon-linux-arm64")" \
      '{version:$v,channel:"stable",createdAt:$t,source:$src,daemon:{amd64:$a,arm64:$b}}' | tr -d '\n' > "$OUT/manifest.json"
    openssl pkeyutl -sign -inkey "$KEY" -rawin -in "$OUT/manifest.json" -out "$OUT/manifest.sig.bin"
    base64 -w0 < "$OUT/manifest.sig.bin" > "$OUT/manifest.json.sig"; rm -f "$OUT/manifest.sig.bin"
    # self-check with the matching public key
    openssl pkey -in "$KEY" -pubout -out "$OUT/.pub" 2>/dev/null; base64 -d < "$OUT/manifest.json.sig" > "$OUT/.sig"
    openssl pkeyutl -verify -pubin -inkey "$OUT/.pub" -rawin -in "$OUT/manifest.json" -sigfile "$OUT/.sig" >/dev/null || die "self-check of the signature failed"
    rm -f "$OUT/.pub" "$OUT/.sig"
    echo "Release $V written to $OUT"; ls -l "$OUT"
    ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1;;
esac

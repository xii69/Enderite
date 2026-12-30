#!/usr/bin/env bash
# Root-side updater. Triggered by enderite-updater.path when the API writes /var/lib/enderite/updates/request.json.
#
# Trust model: the API (unprivileged) only downloads and drops files. This script copies them to a root-only
# directory FIRST (no TOCTOU), then verifies the Ed25519 signature of the manifest against /etc/enderite/release-keys,
# the sha256/size of the archive against the signed manifest, and that the version is newer. Only then it touches the system:
#   1. database dump  2. snapshot of /opt/enderite + the daemon binary  3. installer from the new source  4. health check
# If 3 or 4 fails the snapshot is restored (and the database, if migrations had run) and the old version is started again.
# The result is written to result.json; the API copies it into the update history.
set -Eeuo pipefail
if [[ "${ENDERITE_UPDATER_COPY:-0}" != 1 ]]; then   # the installer replaces this file while it runs: run from a private copy
  t="$(mktemp /tmp/enderite-updater.XXXXXX)"; cp "$0" "$t"; ENDERITE_UPDATER_COPY=1 exec bash "$t" "$@"
fi
[[ ${EUID} -eq 0 ]] || { echo "must run as root" >&2; exit 1; }
UPD="${ENDERITE_UPDATES_DIR:-/var/lib/enderite/updates}"
KEYS="${ENDERITE_KEYS_DIR:-/etc/enderite/release-keys}"
OPT="${ENDERITE_OPT:-/opt/enderite}"
ETC="${ENDERITE_ETC:-/etc/enderite}"
BACKUP_DIR="${ENDERITE_BACKUP_DIR:-/var/backups/enderite}"
DAEMON_BIN="${ENDERITE_DAEMON_BIN:-/usr/local/bin/enderite-daemon}"
read -r -a INSTALLER_ARGS <<< "${ENDERITE_INSTALLER_ARGS:-}"
SERVICES=(enderite-api enderite-panel enderite-daemon)
exec 9>"${ENDERITE_UPDATER_LOCK:-/run/enderite-updater.lock}"; flock -n 9 || { echo "another update is running" >&2; exit 1; }

REQ="$UPD/request.json"; INFLIGHT="$UPD/inflight.json"
[[ -f "$REQ" && ! -L "$REQ" ]] || exit 0
mv -f "$REQ" "$INFLIGHT"
ID="$(jq -r '.id // empty' "$INFLIGHT" 2>/dev/null || true)"; VERSION="$(jq -r '.version // empty' "$INFLIGHT" 2>/dev/null || true)"
LOG="$(mktemp /tmp/enderite-update-log.XXXXXX)"
say() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$LOG"; }
W=""
finish() { # finish STATUS [backupRef]
  local tmp="$UPD/result.tmp"
  jq -n --arg id "$ID" --arg status "$1" --arg log "$(tail -c 15000 "$LOG")" --arg backup "${2:-}" '{id:$id,status:$status,log:$log,backupRef:(if $backup=="" then null else $backup end)}' > "$tmp" 2>/dev/null || true
  chmod 0644 "$tmp"; mv -f "$tmp" "$UPD/result.json"; rm -f "$INFLIGHT" "$LOG"
  if [[ -n "$W" ]]; then rm -rf "${W:?}"; fi
}
reject() { say "REFUSED before any change: $*"; finish FAILED; exit 1; }
[[ "$ID" =~ ^[0-9a-f-]{36}$ && "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || reject "malformed request"

# ── 1. copy to a root-only directory, then verify ──
W="$(mktemp -d /var/tmp/enderite-update.XXXXXX)"; chmod 0700 "$W"
for f in manifest.json manifest.json.sig source.tar.gz; do
  src="$UPD/$VERSION/$f"
  [[ -f "$src" && ! -L "$src" ]] || reject "$f is missing or not a regular file"
  cp --no-dereference "$src" "$W/$f"; [[ -f "$W/$f" && ! -L "$W/$f" ]] || reject "$f is not a regular file"
done
base64 -d < "$W/manifest.json.sig" > "$W/sig.bin" 2>/dev/null || reject "signature is not base64"
[[ "$(stat -c %s "$W/sig.bin")" == 64 ]] || reject "signature has the wrong length"
ok=0; shopt -s nullglob
for k in "$KEYS"/*.pub; do openssl pkeyutl -verify -pubin -inkey "$k" -rawin -in "$W/manifest.json" -sigfile "$W/sig.bin" >/dev/null 2>&1 && { ok=1; break; }; done
shopt -u nullglob
[[ $ok -eq 1 ]] || reject "the manifest signature does not verify against any key in $KEYS"
say "manifest signature verified"
[[ "$(jq -r .version "$W/manifest.json")" == "$VERSION" ]] || reject "manifest version differs from the request"
want_sha="$(jq -r .source.sha256 "$W/manifest.json")"; want_size="$(jq -r .source.size "$W/manifest.json")"
[[ "$(sha256sum "$W/source.tar.gz" | cut -d' ' -f1)" == "$want_sha" && "$(stat -c %s "$W/source.tar.gz")" == "$want_size" ]] || reject "the archive does not match the signed manifest"
CUR="$(jq -r .version "$OPT/apps/api/package.json" 2>/dev/null || echo 0.0.0)"
newest="$(printf '%s\n%s\n' "$CUR" "$VERSION" | sort -V | tail -n1)"
{ [[ "$VERSION" != "$CUR" && "$newest" == "$VERSION" ]]; } || reject "version $VERSION is not newer than the installed $CUR (downgrades are refused)"
if tar -tzf "$W/source.tar.gz" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then reject "the archive contains unsafe paths"; fi
mkdir "$W/src"; tar -xzf "$W/source.tar.gz" -C "$W/src" --no-same-owner
SRC="$W/src/enderite-$VERSION"
[[ -x "$SRC/scripts/install.sh" && "$(jq -r .version "$SRC/apps/api/package.json")" == "$VERSION" ]] || reject "the archive does not contain Enderite $VERSION"
say "archive verified: $CUR -> $VERSION"

# ── 2. point of no return: dump, snapshot ──
DB="$(sed -n 's/^DB_NAME=//p' "$ETC/install.conf" 2>/dev/null | head -n1 || true)"; DB="${DB:-enderite}"
migs() { runuser -u postgres -- psql -tAd "$DB" -c 'select count(*) from _prisma_migrations where finished_at is not null' 2>/dev/null | tr -d ' ' || true; }
MIG_BEFORE="$(migs)"
install -d -m 0700 "$BACKUP_DIR"
DUMP="$BACKUP_DIR/$DB-before-update-$VERSION-$(date +%Y%m%d-%H%M%S).dump"
runuser -u postgres -- pg_dump -Fc "$DB" > "$DUMP" || { rm -f "$DUMP"; reject "could not back up the database '$DB'"; }
chmod 0600 "$DUMP"; say "database dump: $DUMP"
# keep the newest 3 dumps (the same rule as update.sh; this one is among them)
ls -1t "$BACKUP_DIR"/"$DB"-*.dump 2>/dev/null | tail -n +4 | xargs -r rm -f
rm -rf "${OPT:?}.prev"; cp -a --reflink=auto "$OPT" "$OPT.prev"
[[ ! -f "$DAEMON_BIN" ]] || cp -a "$DAEMON_BIN" "$OPT.prev/.daemon-bin"
# also snapshot the systemd units and /etc/enderite (the new installer rewrites both)
rm -rf "${OPT:?}.prev-etc"; install -d -m 0700 "$OPT.prev-etc/systemd"
cp -a "$ETC" "$OPT.prev-etc/etc"
for u in /etc/systemd/system/enderite-*.service /etc/systemd/system/enderite-*.path; do [[ -e "$u" ]] && cp -a "$u" "$OPT.prev-etc/systemd/"; done
say "snapshot of the current version: $OPT.prev"

systemd() { [[ " ${INSTALLER_ARGS[*]} " == *" --no-systemd "* ]] || systemctl "$@"; }
INSTALLER=install.sh
VERIFY_CMD="${ENDERITE_VERIFY_CMD:-$OPT/scripts/install.sh --verify}"
healthy() { say "health check: $VERIFY_CMD"; bash -c "$VERIFY_CMD" >>"$LOG" 2>&1; }

# A healthy system can still be running the old code, so also check what is actually installed.
installed_as_requested() {
  local have dv
  have="$(jq -r .version "$OPT/apps/api/package.json" 2>/dev/null || echo unknown)"
  dv="$("$DAEMON_BIN" -version 2>/dev/null || echo unknown)"
  [[ "$have" == "$VERSION" && "$dv" == "$VERSION" ]] && { say "installed version confirmed: $VERSION"; return 0; }
  say "expected version $VERSION, but the panel is at $have and the daemon at $dv"
  return 1
}

# ── 3. install + 4. health check ──
fail_reason=""
say "running the installer from the new release"
if "$SRC/scripts/$INSTALLER" --yes --source "$SRC" "${INSTALLER_ARGS[@]}" >>"$LOG" 2>&1; then
  if ! installed_as_requested; then fail_reason="the installed version is not $VERSION after the update"
  elif healthy; then say "update to $VERSION succeeded"; rm -rf "${UPD:?}/${VERSION:?}"; finish SUCCEEDED "$DUMP"; exit 0
  else fail_reason="the health check failed after the update"; fi
else fail_reason="the installer failed"; fi

# ── rollback ──
say "ROLLING BACK: $fail_reason"
systemd stop "${SERVICES[@]}" || true
rsync -a --checksum --delete --exclude /.daemon-bin "$OPT.prev/" "$OPT/"
if [[ -f "$OPT.prev/.daemon-bin" ]]; then cp -a "$OPT.prev/.daemon-bin" "$DAEMON_BIN.rollback" && mv -f "$DAEMON_BIN.rollback" "$DAEMON_BIN"; fi
# units and configuration as they were before the installer touched them
if [[ -d "$OPT.prev-etc/etc" ]]; then rsync -a --checksum "$OPT.prev-etc/etc/" "$ETC/"; fi
if compgen -G "$OPT.prev-etc/systemd/*" >/dev/null; then cp -a "$OPT.prev-etc/systemd/." /etc/systemd/system/; fi
MIG_AFTER="$(migs)"
if [[ -z "$MIG_BEFORE" || -z "$MIG_AFTER" || "$MIG_BEFORE" != "$MIG_AFTER" ]]; then
  say "migrations changed ($MIG_BEFORE -> ${MIG_AFTER:-unknown}): restoring the database from $DUMP"
  # Recreate the database from the dump: "pg_restore --clean" would leave tables that only the new version created
  # (and a retry of that migration would then fail with "already exists").
  DBUSER="$(sed -n 's/^DB_USER=//p' "$ETC/install.conf" 2>/dev/null | head -n1 || true)"; DBUSER="${DBUSER:-$DB}"
  if runuser -u postgres -- psql -qAt -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" >>"$LOG" 2>&1 \
     && runuser -u postgres -- createdb -O "$DBUSER" "$DB" >>"$LOG" 2>&1; then
    runuser -u postgres -- pg_restore --no-owner --role="$DBUSER" -d "$DB" < "$DUMP" >>"$LOG" 2>&1 || say "WARNING: pg_restore reported problems (see above)"
  else say "WARNING: could not recreate the database '$DB'; restore $DUMP by hand"; fi
fi
systemd daemon-reload || true
systemd start "${SERVICES[@]}" || true
if healthy; then say "rolled back to $CUR: the old version is running again"; finish ROLLED_BACK "$DUMP"; exit 1; fi
say "ROLLBACK DID NOT RESTORE A HEALTHY SYSTEM. Code snapshot: $OPT.prev, database dump: $DUMP. See: journalctl -u enderite-api -n 80"
finish FAILED "$DUMP"; exit 1

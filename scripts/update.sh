#!/usr/bin/env bash
# Enderite updater for Ubuntu and Debian.
#   sudo ./scripts/update.sh                 # pull the latest main, back up the database, rebuild, migrate, restart, verify
#   sudo ./scripts/update.sh --ref v1.2.0    # a branch or tag
#   sudo ./scripts/update.sh --no-backup     # skip the pre-update database dump
#   sudo ./scripts/update.sh --yes           # no confirmation questions (recommended answers)
# Everything else is passed to the installer (install.sh), which remembers your earlier choices
# (domain, TLS mode, ports ...) and keeps the database, secrets, daemon certificate and all server data.
# Running Minecraft servers are NOT stopped: only the panel, API and daemon restart (containers keep running).
set -Eeuo pipefail
[[ ${EUID} -eq 0 ]] || { echo "run as root: sudo $0 $*" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ETC=/etc/enderite
BACKUP_DIR=/var/backups/enderite
KEEP=3   # database dumps kept in $BACKUP_DIR (newest first; older ones are deleted)
BACKUP=1; PULL=1; YES=0; PASS=()

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "error: $*" >&2; exit 1; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-backup) BACKUP=0; shift;;
    --no-pull) PULL=0; shift;;
    -y|--yes) YES=1; PASS+=(--yes); shift;;
    -h|--help) usage; exit 0;;
    --uninstall|--purge) die "use scripts/uninstall.sh to remove Enderite";;
    *) PASS+=("$1"); shift;;
  esac
done

command -v apt-get >/dev/null 2>&1 || die "unsupported system: Enderite supports Ubuntu and Debian (apt) only"
INSTALLER="$HERE/install.sh"
[[ -x "$INSTALLER" ]] || die "$INSTALLER not found or not executable"
[[ -f "$ETC/api.env" ]] || die "no installation found ($ETC/api.env is missing). Install first: sudo $INSTALLER"

conf() { sed -n "s/^$1=//p" "$ETC/install.conf" 2>/dev/null | head -n1 || true; }
DB_NAME="$(conf DB_NAME)"; DB_NAME="${DB_NAME:-enderite}"

# 0. Say what is about to happen and ask, unless --yes was given or this is the re-exec after the pull.
if [[ "${ENDERITE_UPDATE_REEXEC:-0}" != 1 ]]; then
  cur="$(conf REVISION)"; running="$(docker ps -q --filter 'name=^enderite-' 2>/dev/null | wc -l | tr -d ' \n' || true)"
  echo "Update Enderite${cur:+ (installed revision $cur)}"
  echo "  - the panel, API and daemon restart: the panel is unreachable for a minute or so"
  echo "  - ${running:-0} running Minecraft container(s) are NOT stopped; players stay connected"
  [[ $BACKUP -eq 1 ]] && echo "  - the database '$DB_NAME' is dumped to $BACKUP_DIR first (the last $KEEP dumps are kept)"
  echo "  - secrets, certificates, servers and your earlier choices are kept; the installer asks again only if something new needs a decision"
  if [[ $YES -ne 1 ]]; then
    if { : </dev/tty; } 2>/dev/null; then
      read -r -p "Go ahead? [Y/n] " a </dev/tty || a=n
      [[ -z "$a" || "$a" =~ ^[Yy] ]] || { echo "Nothing was changed."; exit 0; }
    else
      die "this needs a confirmation but there is no terminal: re-run in a terminal or pass --yes"
    fi
  fi
fi

# 1. Refresh the checkout this script lives in (the installer fetches its own copy when run without one).
if [[ $PULL -eq 1 && -d "$HERE/../.git" ]]; then
  echo "==> Updating the checkout in $(cd "$HERE/.." && pwd)"
  before="$(git -C "$HERE/.." rev-parse --short HEAD)"
  if [[ -n "$(git -C "$HERE/.." status --porcelain --untracked-files=no)" ]]; then
    die "the checkout has local changes; commit or stash them, or re-run with --no-pull to build exactly what is here"
  fi
  GIT_TERMINAL_PROMPT=0 git -C "$HERE/.." pull --ff-only 2>&1 | sed 's/^/    /' || die "git pull failed"
  after="$(git -C "$HERE/.." rev-parse --short HEAD)"
  echo "    $before -> $after"
  # the pull may have replaced this script and the installer: continue with the fresh copies
  if [[ "${ENDERITE_UPDATE_REEXEC:-0}" != 1 ]]; then
    export ENDERITE_UPDATE_REEXEC=1
    args=(--no-pull); [[ $BACKUP -eq 1 ]] || args+=(--no-backup); [[ $YES -eq 1 ]] && args+=(--yes)
    exec "$HERE/update.sh" "${args[@]}" ${PASS[@]+"${PASS[@]}"}
  fi
fi

# 2. Database dump, so a failed migration can be undone.
if [[ $BACKUP -eq 1 ]]; then
  echo "==> Backing up database '$DB_NAME'"
  command -v pg_dump >/dev/null 2>&1 || die "pg_dump not found; install the PostgreSQL client tools or pass --no-backup"
  install -d -m 0700 "$BACKUP_DIR"
  OUT="$BACKUP_DIR/$DB_NAME-$(date +%Y%m%d-%H%M%S).dump"
  runuser -u postgres -- pg_dump -Fc "$DB_NAME" > "$OUT" || { rm -f "$OUT"; die "database dump failed (nothing was changed)"; }
  chmod 0600 "$OUT"
  echo "    $OUT ($(du -h "$OUT" | cut -f1))"
  ls -1t "$BACKUP_DIR"/"$DB_NAME"-*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
fi

# 3. Rebuild and restart through the installer (idempotent: runs migrations, keeps secrets and certificates).
echo "==> Running $(basename "$INSTALLER")"
if ! "$INSTALLER" ${PASS[@]+"${PASS[@]}"}; then
  echo >&2
  echo "The update did not finish. Your servers' data is untouched." >&2
  [[ ${OUT:-} ]] && echo "Database dump from before the update: $OUT" >&2
  echo "Inspect: journalctl -u enderite-api -u enderite-panel -u enderite-daemon -n 80" >&2
  echo "Re-run:  sudo $0   (the installer is safe to repeat)" >&2
  [[ ${OUT:-} ]] && echo "Restore the database (only if a migration broke it): sudo systemctl stop enderite-api && sudo sh -c 'runuser -u postgres -- pg_restore --clean --if-exists -d $DB_NAME < $OUT' && sudo systemctl start enderite-api" >&2
  exit 1
fi
echo
echo "Update finished. Check anytime with: sudo $INSTALLER --verify"

#!/usr/bin/env bash
# Enderite uninstaller for Ubuntu and Debian.
#   sudo ./scripts/uninstall.sh                  # remove services, nginx site and daemon binary; KEEP data, database, config
#   sudo ./scripts/uninstall.sh --purge --yes    # ALSO delete the database, /etc/enderite, /opt/enderite and ALL server data + containers
# A purge first writes a database dump to /var/backups/enderite (kept after the purge) unless --no-backup is given.
# Installed packages (PostgreSQL, Redis/Valkey, Docker, nginx, Node, Go) are never removed: other software may use them.
set -Eeuo pipefail
[[ ${EUID} -eq 0 ]] || { echo "run as root: sudo $0 $*" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ETC=/etc/enderite; BACKUP_DIR=/var/backups/enderite
PURGE=0; YES=0; BACKUP=1; PASS=()
die() { echo "error: $*" >&2; exit 1; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --purge) PURGE=1; shift;;
    -y|--yes) YES=1; shift;;
    --no-backup) BACKUP=0; shift;;
    -h|--help) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) PASS+=("$1"); shift;;
  esac
done
command -v apt-get >/dev/null 2>&1 || die "unsupported system: Enderite supports Ubuntu and Debian (apt) only"
INSTALLER="$HERE/install.sh"
[[ -x "$INSTALLER" ]] || die "$INSTALLER not found or not executable"

if [[ $PURGE -eq 1 ]]; then
  if [[ $YES -ne 1 ]]; then
    { : </dev/tty; } 2>/dev/null || die "--purge deletes the database, configuration and ALL server data and needs a confirmation, but there is no terminal. Nothing was changed; re-run in a terminal or add --yes."
    echo "--purge permanently deletes Enderite's database, /etc/enderite, /opt/enderite, ALL Minecraft server data and their containers."
    echo "A database dump is written to $BACKUP_DIR first and kept."
    read -r -p "Type DELETE to continue: " a </dev/tty || a=
    [[ "$a" == DELETE ]] || { echo "Nothing was changed."; exit 0; }
  fi
  if [[ $BACKUP -eq 1 ]]; then
    db="$(sed -n 's/^DB_NAME=//p' "$ETC/install.conf" 2>/dev/null | head -n1 || true)"; db="${db:-enderite}"
    if command -v pg_dump >/dev/null 2>&1 && runuser -u postgres -- psql -tAc "select 1 from pg_database where datname='$db'" 2>/dev/null | grep -q 1; then
      install -d -m 0700 "$BACKUP_DIR"
      out="$BACKUP_DIR/$db-before-purge-$(date +%Y%m%d-%H%M%S).dump"
      runuser -u postgres -- pg_dump -Fc "$db" > "$out" && chmod 0600 "$out" && echo "Database dump kept at $out" \
        || { rm -f "$out"; die "could not dump the database; nothing was changed (use --no-backup to purge anyway)"; }
    fi
  fi
  exec "$INSTALLER" --uninstall --purge --yes ${PASS[@]+"${PASS[@]}"}
fi
if [[ $YES -eq 1 ]]; then exec "$INSTALLER" --uninstall --yes ${PASS[@]+"${PASS[@]}"}; fi
exec "$INSTALLER" --uninstall ${PASS[@]+"${PASS[@]}"}

#!/usr/bin/env bash
# Enderite node installer: turns this machine into a node that a panel on ANOTHER machine manages.
# It installs only Docker, the Enderite daemon and its service. There is no web panel, no database and no Redis here.
#
#   1. On the panel: Nodes -> Enrol a node -> "Create one-time token". The panel shows the exact command.
#   2. On this machine, as root:
#        curl -fsSL https://panel.example.com/api/v1/nodes/enroll/install-node.sh -o install-node.sh
#        sudo bash install-node.sh --panel https://panel.example.com --token TOKEN --address THIS_MACHINES_IP
#
# The daemon binary and unit files are downloaded from the panel itself (the token authorises it), so this machine runs
# exactly the version the panel runs and needs nothing from GitHub. The daemon makes its own secret and certificate and
# the panel pins the certificate; nothing is copied by hand. Also available as: install.sh --node-only ...
set -euo pipefail

# Paths can be overridden for tests (ENDERITE_NODE_TEST=1 also skips packages, users, systemd and the firewall).
USER_NAME=enderite
BIN="${ENDERITE_NODE_BIN:-/usr/local/bin/enderite-daemon}"
ETC="${ENDERITE_NODE_ETC:-/etc/enderite}"
DATA="${ENDERITE_NODE_DATA:-/var/lib/enderite}"
UNIT_DIR="${ENDERITE_NODE_UNITS:-/etc/systemd/system}"
TEST_MODE="${ENDERITE_NODE_TEST:-0}"

PANEL=""; TOKEN="${ENDERITE_ENROLL_TOKEN:-}"; ADDRESS=""; NAME=""; PORT=8443
PANEL_FP=""; INSECURE=0; DAEMON_BINARY=""; HARD_QUOTA=""; FIREWALL=""; PANEL_IPS=""; ASSUME_YES=0; CHECK_ONLY=0

if [[ -t 1 ]]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; Z=$'\e[0m'; else B=""; G=""; Y=""; R=""; Z=""; fi
step() { echo; echo "${B}==> $*${Z}"; }
info() { echo "    $*"; }
ok()   { echo "    ${G}ok${Z} $*"; }
warn() { echo "    ${Y}warning:${Z} $*" >&2; }
die()  { echo "${R}error:${Z} $*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: sudo bash install-node.sh --panel URL --token TOKEN [options]

Required:
  --panel URL            The panel's address, e.g. https://panel.example.com (the page you open in the browser).
  --token TOKEN          The one-time token from the panel (Nodes -> Enrol a node). Or set ENDERITE_ENROLL_TOKEN.

Options:
  --address HOST         Name or IP the PANEL uses to reach this machine. Default: this machine's primary IP.
  --name NAME            Node name (default: the name chosen in the panel).
  --port N               Port the daemon listens on (default 8443). Open it to the panel only.
  --panel-fingerprint H  SHA-256 fingerprint (hex) of the panel's certificate, for a self-signed panel.
  --allow-insecure-panel Allow an http:// panel. The token and the files then cross the network unencrypted: testing only.
  --daemon-binary FILE   Use this daemon binary instead of downloading it from the panel (needed when the panel's CPU
                         type differs from this machine's, or the panel has no binary to hand out).
  --hard-quota           Give every server its own size-limited ext4 filesystem (needs systemd, e2fsprogs, loop devices).
  --no-hard-quota        Only check disk limits. Default: hard quota when this machine can do it.
  --panel-ip IP[,IP...]  Addresses the panel connects from, for the firewall rule. Default: what the panel's host name resolves to.
  --no-firewall          Do not add a firewall rule (ufw / firewalld). Otherwise a rule for the panel's IP is added when one is active.
  --check                Look at this machine and print what would be done. Changes nothing.
  --yes, -y              Do not ask questions.
  --help                 This text.
EOF
}

while (( $# )); do
  case "$1" in
    --panel) PANEL="${2:?}"; shift 2;;
    --token) TOKEN="${2:?}"; shift 2;;
    --address) ADDRESS="${2:?}"; shift 2;;
    --name) NAME="${2:?}"; shift 2;;
    --port) PORT="${2:?}"; shift 2;;
    --panel-fingerprint) PANEL_FP="${2:?}"; shift 2;;
    --allow-insecure-panel) INSECURE=1; shift;;
    --daemon-binary) DAEMON_BINARY="${2:?}"; shift 2;;
    --hard-quota) HARD_QUOTA=1; shift;;
    --no-hard-quota) HARD_QUOTA=0; shift;;
    --panel-ip) PANEL_IPS="${2:?}"; shift 2;;
    --no-firewall) FIREWALL=0; shift;;
    --check) CHECK_ONLY=1; shift;;
    --yes|-y) ASSUME_YES=1; shift;;
    --node-only) shift;;
    -h|--help) usage; exit 0;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2;;
  esac
done

# ---------------------------------------------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------------------------------------------
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1 && $1 <= 65535 )); }
panel_host() { local u="${1#*://}"; u="${u%%/*}"; u="${u##*@}"; if [[ "$u" == \[*\]* ]]; then u="${u#\[}"; u="${u%%\]*}"; else u="${u%%:*}"; fi; printf '%s' "$u"; }
panel_port() { local u="${1#*://}"; u="${u%%/*}"; u="${u##*@}"; if [[ "$u" =~ :([0-9]+)$ ]]; then printf '%s' "${BASH_REMATCH[1]}"; elif [[ "$1" == http://* ]]; then printf 80; else printf 443; fi; }
valid_ip() { [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ || "$1" =~ ^[0-9a-fA-F:]+:[0-9a-fA-F:]*$ ]]; }
arch_name() { case "$1" in x86_64|amd64) echo amd64;; aarch64|arm64) echo arm64;; *) return 1;; esac; }
primary_ip() { ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}'; }
# every address a name resolves to (IPv4 and IPv6), one per line; an IP literal is returned as it is
resolve_ips() { if valid_ip "$1"; then echo "$1"; else getent ahosts "$1" 2>/dev/null | awk '{print $1}' | sort -u; fi; }
# the quota unit has placeholders the panel installer fills in
fill_quota_unit() { sed -e "s#@DATA@#$DATA#g" -e "s#@OWNER@#$1:$2#g" -e "s#@UID@#$1#g" -e "s#@GID@#$2#g"; }
quota_capable() { [[ $EUID -eq 0 && $TEST_MODE != 1 ]] && command -v systemctl >/dev/null 2>&1 && command -v mkfs.ext4 >/dev/null 2>&1 && command -v e2fsck >/dev/null 2>&1 && command -v resize2fs >/dev/null 2>&1 && command -v mount >/dev/null 2>&1 && [[ -e /dev/loop-control ]]; }

# Download one file from the panel. With a pinned panel certificate the connection is checked against the key of the
# certificate that matches the fingerprint, so a machine in the middle cannot hand out a different daemon.
CURL_PIN=()
setup_pin() {
  [[ -n "$PANEL_FP" ]] || return 0
  local host port fp spki
  host="$(panel_host "$PANEL")"; port="$(panel_port "$PANEL")"
  local pem; pem="$(mktemp)"
  echo | openssl s_client -connect "$host:$port" -servername "$host" 2>/dev/null | openssl x509 -outform PEM > "$pem" 2>/dev/null || { rm -f "$pem"; die "could not read the panel's certificate from $host:$port"; }
  fp="$(openssl x509 -in "$pem" -outform DER | sha256sum | cut -d' ' -f1)"
  [[ "$fp" == "$(echo "$PANEL_FP" | tr -d ':' | tr 'A-F' 'a-f')" ]] || { rm -f "$pem"; die "the panel's certificate ($fp) does not match --panel-fingerprint"; }
  spki="$(openssl x509 -in "$pem" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)"
  rm -f "$pem"
  CURL_PIN=(-k --pinnedpubkey "sha256//$spki")
}
fetch_from_panel() { # fetch_from_panel FILE DEST
  local f="$1" dest="$2" code hdr body want got
  hdr="$(mktemp)"; body="$(mktemp)"
  code="$(curl -sS --connect-timeout 15 --max-time 300 "${CURL_PIN[@]}" -H "X-Enderite-Token: $TOKEN" -D "$hdr" -o "$body" -w '%{http_code}' \
    "${PANEL%/}/api/v1/nodes/enroll/files?file=$f&arch=$ARCH" 2>/dev/null)" || { rm -f "$hdr" "$body"; die "could not reach the panel at $PANEL (check the address and that this machine can reach it)"; }
  if [[ "$code" != 200 ]]; then
    local msg; msg="$(sed -n 's/.*"message":"\([^"]*\)".*/\1/p' "$body" | head -n1)"
    rm -f "$hdr" "$body"; die "the panel did not hand out $f (HTTP $code): ${msg:-no details}"
  fi
  want="$(tr -d '\r' < "$hdr" | awk 'tolower($1) == "x-enderite-sha256:" {print $2}' | head -n1)"
  got="$(sha256sum "$body" | cut -d' ' -f1)"
  [[ -n "$want" && "$want" == "$got" ]] || { rm -f "$hdr" "$body"; die "the downloaded $f does not match the checksum the panel sent"; }
  mv -f "$body" "$dest"; rm -f "$hdr"
}

# Everything below only runs when the script is executed, not when the tests source it.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

# ---------------------------------------------------------------------------------------------------------------
# checks
# ---------------------------------------------------------------------------------------------------------------
[[ -n "$PANEL" ]] || { usage >&2; die "--panel is required"; }
[[ -n "$TOKEN" ]] || { usage >&2; die "--token is required (create one in the panel under Nodes -> Enrol a node)"; }
[[ "$PANEL" =~ ^https?://[^/]+ ]] || die "--panel must start with https:// (or http:// with --allow-insecure-panel)"
if [[ "$PANEL" == http://* && $INSECURE -ne 1 ]]; then die "the panel address is http://: the token and the daemon would cross the network unencrypted. Use https://, or add --allow-insecure-panel for a test."; fi
valid_port "$PORT" || die "--port must be a number between 1 and 65535"
[[ -z "$PANEL_FP" || "$PANEL" == https://* ]] || die "--panel-fingerprint only makes sense with an https:// panel"
if [[ $EUID -ne 0 && $CHECK_ONLY -ne 1 ]]; then die "run this as root (sudo bash install-node.sh ...)"; fi
ARCH="$(arch_name "$(uname -m)")" || die "this CPU ($(uname -m)) is not supported; the daemon exists for x86-64 and arm64"
if [[ $TEST_MODE != 1 ]]; then
  [[ "$(uname -s)" == Linux ]] || die "this installer is for Linux"
  command -v systemctl >/dev/null 2>&1 || die "systemd is required (the daemon runs as a systemd service)"
  command -v apt-get >/dev/null 2>&1 || command -v docker >/dev/null 2>&1 || die "this installer installs packages with apt (Ubuntu/Debian). On other systems install Docker yourself first, then run it again."
fi
[[ ! -f "$ETC/daemon.json" ]] || die "$ETC/daemon.json already exists: this machine is already a node. To update its daemon see 'Updating other machines' in the Enderite guide. To start over, stop the service and move $ETC away first."
[[ -n "$ADDRESS" ]] || ADDRESS="$(primary_ip)"
[[ -n "$ADDRESS" ]] || die "could not work out this machine's address; pass --address (the name or IP the panel uses to reach it)"
if [[ -z "$HARD_QUOTA" ]]; then if quota_capable; then HARD_QUOTA=1; else HARD_QUOTA=0; fi; fi
if [[ "$HARD_QUOTA" == 1 ]] && ! quota_capable; then die "--hard-quota needs root, systemd, e2fsprogs (mkfs.ext4, e2fsck, resize2fs, mount) and loop devices (/dev/loop-control). Install e2fsprogs or use --no-hard-quota."; fi

FW=none
if [[ "$FIREWALL" != 0 && $TEST_MODE != 1 ]]; then
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then FW=ufw
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then FW=firewalld; fi
fi
if [[ -z "$PANEL_IPS" ]]; then PANEL_IPS="$(resolve_ips "$(panel_host "$PANEL")" | paste -sd, -)"; fi
IFS=',' read -r -a PIPS <<< "$PANEL_IPS"
for ip in "${PIPS[@]}"; do [[ -z "$ip" ]] || valid_ip "$ip" || die "--panel-ip: '$ip' is not an IP address"; done
if [[ "$FW" != none && ${#PIPS[@]} -eq 0 ]]; then die "could not work out which IP the panel connects from (looked up $(panel_host "$PANEL")). Pass --panel-ip, or --no-firewall and open port $PORT to the panel yourself."; fi

echo; echo "${B}Plan${Z}"
echo "  - Make this machine a node for the panel at $PANEL; the panel will reach it at $ADDRESS:$PORT."
command -v docker >/dev/null 2>&1 && echo "  - Docker is already installed; it is left alone." || echo "  - Install Docker (the docker.io package)."
echo "  - Create the system user '$USER_NAME' (no login) in the 'docker' group. Docker access is root-equivalent on this machine; the daemon only answers requests signed with its own secret."
if [[ -n "$DAEMON_BINARY" ]]; then echo "  - Install the daemon from $DAEMON_BINARY."; else echo "  - Download the daemon ($ARCH) and its service files from the panel."; fi
echo "  - The daemon creates its own secret and TLS certificate; the panel pins the certificate. Config goes to $ETC."
if [[ "$HARD_QUOTA" == 1 ]]; then echo "  - Hard disk limits: each server's data becomes a size-limited ext4 filesystem (service enderite-quota)."; else echo "  - Disk limits stay soft (a server over its limit is stopped within about 20 seconds)."; fi
case "$FW" in
  ufw) echo "  - Firewall (ufw): allow TCP $PORT only from ${PANEL_IPS}. Minecraft ports are not opened here; Enderite publishes them per server and you open them yourself.";;
  firewalld) echo "  - Firewall (firewalld): allow TCP $PORT only from ${PANEL_IPS}.";;
  *) echo "  - Firewall: no rule is added. Allow TCP $PORT from the panel's IP (${PANEL_IPS:-unknown}) and nobody else.";;
esac
echo "  - Nothing else is installed: no web panel, database or Redis."
if [[ $CHECK_ONLY -eq 1 ]]; then echo; echo "(--check: nothing was changed.)"; exit 0; fi
if [[ $ASSUME_YES -ne 1 && -r /dev/tty ]]; then
  printf '\nContinue? [Y/n] '; read -r a </dev/tty || a=""; case "${a:-Y}" in [Yy]*) ;; *) die "stopped; nothing was changed";; esac
fi

# ---------------------------------------------------------------------------------------------------------------
# install
# ---------------------------------------------------------------------------------------------------------------
if [[ $TEST_MODE != 1 ]]; then
  step "Packages"
  need=(ca-certificates curl openssl iproute2 jq)
  command -v docker >/dev/null 2>&1 || need+=(docker.io)
  [[ "$HARD_QUOTA" != 1 ]] || need+=(e2fsprogs)
  missing=(); for p in "${need[@]}"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  if command -v apt-get >/dev/null 2>&1 && (( ${#missing[@]} )); then
    apt-get update -qq && apt-get install -y -qq --no-install-recommends --no-upgrade "${missing[@]}" >/dev/null
    ok "installed ${missing[*]}"
  else ok "nothing to install"; fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  docker info >/dev/null 2>&1 || warn "docker is installed but not answering yet; the daemon will wait for it"

  step "User and folders"
  getent group docker >/dev/null || groupadd docker
  if id "$USER_NAME" >/dev/null 2>&1; then ok "user $USER_NAME exists"; else useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$USER_NAME"; ok "created user $USER_NAME"; fi
  usermod -aG docker "$USER_NAME"
fi
install -d -m 0755 "$DATA" "$ETC"
[[ $TEST_MODE == 1 ]] || { chown "$USER_NAME:$USER_NAME" "$DATA"; }
command -v jq >/dev/null 2>&1 || die "jq is needed"

step "Daemon files"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
setup_pin
if [[ -n "$DAEMON_BINARY" ]]; then
  [[ -f "$DAEMON_BINARY" ]] || die "--daemon-binary: $DAEMON_BINARY does not exist"
  cp "$DAEMON_BINARY" "$WORK/daemon"
else
  fetch_from_panel daemon "$WORK/daemon"
fi
fetch_from_panel daemon.service "$WORK/daemon.service"
[[ "$HARD_QUOTA" != 1 ]] || fetch_from_panel quota.service "$WORK/quota.service"
chmod 0755 "$WORK/daemon"
install -d -m 0755 "$(dirname "$BIN")"
install -m 0755 "$WORK/daemon" "$BIN.new" && mv -f "$BIN.new" "$BIN"
ok "daemon installed at $BIN"

step "Enrolling with the panel"
enroll_args=(enroll -panel "$PANEL" -token "$TOKEN" -address "$ADDRESS" -listen "0.0.0.0:$PORT" -config "$ETC/daemon.json" -data-root "$DATA")
[[ -z "$NAME" ]] || enroll_args+=(-name "$NAME")
[[ -z "$PANEL_FP" ]] || enroll_args+=(-panel-fingerprint "$PANEL_FP")
[[ $INSECURE -ne 1 ]] || enroll_args+=(-allow-insecure-panel)
"$BIN" "${enroll_args[@]}" || die "enrolment failed (see above). Nothing is running yet; fix the problem and run this script again with a NEW token."
if [[ $TEST_MODE != 1 ]]; then chown root:"$USER_NAME" "$ETC" "$ETC/daemon.json" "$ETC/daemon.crt" "$ETC/daemon.key"; chmod 0750 "$ETC"; fi
chmod 0640 "$ETC/daemon.json" "$ETC/daemon.key" 2>/dev/null || true; chmod 0644 "$ETC/daemon.crt" 2>/dev/null || true

if [[ $TEST_MODE == 1 ]]; then
  step "Done (test mode: no services, users or firewall were touched)"
  exit 0
fi

step "Services"
install -m 0644 "$WORK/daemon.service" "$UNIT_DIR/enderite-daemon.service"
if [[ "$HARD_QUOTA" == 1 ]]; then
  qu="$(id -u "$USER_NAME")"; qg="$(id -g "$USER_NAME")"
  fill_quota_unit "$qu" "$qg" < "$WORK/quota.service" > "$UNIT_DIR/enderite-quota.service"
  tmp="$(mktemp)"; jq '.quota="loop"' "$ETC/daemon.json" > "$tmp" && cat "$tmp" > "$ETC/daemon.json"; rm -f "$tmp"
  ok "hard disk limits enabled (service enderite-quota)"
fi
systemctl daemon-reload
if [[ "$HARD_QUOTA" == 1 ]]; then systemctl enable --now enderite-quota >/dev/null 2>&1; fi
systemctl enable --now enderite-daemon >/dev/null 2>&1
sleep 2
systemctl is-active --quiet enderite-daemon || die "the daemon did not start: journalctl -u enderite-daemon -n 50"
ok "service enderite-daemon is running"
for _ in 1 2 3 4 5; do [[ -n "$(ss -H -ltn "sport = :$PORT" 2>/dev/null)" ]] && break; sleep 1; done
[[ -n "$(ss -H -ltn "sport = :$PORT" 2>/dev/null)" ]] && ok "listening on port $PORT" || warn "nothing listens on port $PORT yet: journalctl -u enderite-daemon -n 50"

step "Firewall"
case "$FW" in
  ufw) for ip in "${PIPS[@]}"; do [[ -z "$ip" ]] || { ufw allow from "$ip" to any port "$PORT" proto tcp comment 'Enderite panel' >/dev/null && ok "ufw: TCP $PORT allowed from $ip"; }; done;;
  firewalld) for ip in "${PIPS[@]}"; do [[ -z "$ip" ]] || { fam=ipv4; [[ "$ip" == *:* ]] && fam=ipv6; firewall-cmd --permanent --add-rich-rule="rule family=$fam source address=$ip port port=$PORT protocol=tcp accept" >/dev/null && ok "firewalld: TCP $PORT allowed from $ip"; }; done; firewall-cmd --reload >/dev/null;;
  *) info "no active ufw/firewalld found (or --no-firewall): nothing was changed. Make sure TCP $PORT is reachable from ${PANEL_IPS:-the panel} only.";;
esac

cat <<EOF

${B}This machine is now a node.${Z}
  Open the panel's Nodes page: it should show this machine online within a minute.
  Create servers on it by choosing this node (or leave the choice on automatic).
  Logs:    journalctl -u enderite-daemon -f
  Config:  $ETC/daemon.json   Data: $DATA
  Open the Minecraft ports of the servers you create here in this machine's firewall / provider panel.
EOF

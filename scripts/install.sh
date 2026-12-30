#!/usr/bin/env bash
# Enderite installer for Ubuntu (22.04 / 24.04; other apt-based systems are best effort).
#
# Installs and starts everything on ONE machine: PostgreSQL, Redis, Docker, the Enderite API, panel and daemon
# (as systemd services) and an nginx reverse proxy. Safe to re-run: re-running upgrades the code and keeps all
# secrets, the database and your servers.
#
#   sudo ./scripts/install.sh                          # fresh install: asks how to serve the panel (domain / self-signed / plain HTTP)
#   sudo ./scripts/install.sh --http                   # plain HTTP on the panel's own port (home network only: passwords travel unencrypted)
#   sudo ./scripts/install.sh --self-signed            # HTTPS with a self-signed certificate (browser warning)
#   sudo ./scripts/install.sh --domain panel.example.com --email you@example.com   # HTTPS via Let's Encrypt
#   sudo ./scripts/install.sh --https                  # no nginx, but HTTPS on the panel port (built-in TLS, self-signed unless --tls-cert/--tls-key)
#   sudo ./scripts/install.sh --help
#
# Run it from a checkout of the repository (git clone https://github.com/xii69/Enderite.git); --source is picked up
# automatically. Setting GITHUB_TOKEN is only needed when installing from a fork that is private.
set -Eeuo pipefail

# ----------------------------------------------------------------------------------------------------------------
# Defaults
# ----------------------------------------------------------------------------------------------------------------
OPT=/opt/enderite                 # built copy of the code
SRC_CLONE=/opt/enderite-src       # git checkout used when installing from GitHub
ETC=/etc/enderite
DATA=/var/lib/enderite
USER_NAME=enderite
NODE_MAJOR=22
PNPM_VERSION=10.28.0
API_PORT=4000
PANEL_PORT=3000
DAEMON_PORT=8443
REPO_URL="${ENDERITE_REPO:-https://github.com/xii69/Enderite.git}"
REF=main
SOURCE_DIR=""; FORCE_BUILD=0; PREBUILT=0
HOST=""
DOMAIN=""
EMAIL=""
TLS_MODE=""            # http | selfsigned | letsencrypt (empty = keep previous / http)
NO_NGINX=0; WANT_NGINX=0
WANT_HTTP=0           # --http: plain HTTP on a fresh install, no question
SERVE_SET=0           # 1 when an option on the command line already says how to serve the panel (then no question is asked)
SERVE_DEFAULT=selfsigned   # what a fresh install picks under --yes / --check, and the answer Enter takes: selfsigned | http
HARD_QUOTA=""   # "" = decide (on when this machine can do it), 1 = required, 0 = off
DIRECT_TLS=0; TLS_CERT_FILE=""; TLS_KEY_FILE=""; PANEL_INNER_PORT=""   # built-in HTTPS in direct mode (no nginx)
PUBLIC_URL=""
ADMIN_USER=""
ADMIN_PASSWORD="${ENDERITE_ADMIN_PASSWORD:-}"
DB_NAME=enderite
DB_USER=enderite
REDIS_URL_OVERRIDE=""
NO_SYSTEMD=0
REDIS_SVC=redis-server
REDIS_CONF=/etc/redis/redis.conf
NGX_FILE=/etc/nginx/sites-available/enderite
ACTION=install         # install | uninstall | verify
PURGE=0
CONFIRM=0
ASSUME_YES=0           # --yes: take the recommended (never destructive) answer to every question
CHECK_ONLY=0           # --check: scan and print the plan, change nothing
OPT_API_PORT=""; OPT_PANEL_PORT=""; OPT_DAEMON_PORT=""; OPT_HTTP_PORT=""; OPT_HTTPS_PORT=""; OPT_NGINX_ADD=0; UPDATE_URL=""
NGX_STRATEGY=""        # fresh | add | port | none (how nginx is used; see decide_nginx)
HTTP_PORT=80; HTTPS_PORT=443
REDIS_MODE=""          # system | dedicated | shared | external | keep
REDIS_PORT=6390; REDIS_DB=0
REDIS_BIN=redis-server
DISABLED_DEFAULT_SITE=0
TOOLS=/opt/enderite-tools          # private Node.js / Go / pnpm (the system's copies are never replaced)
REDIS_MARK=/etc/enderite/.redis-installed-by-enderite   # this installer added the redis-server package (see decide_redis)

# ----------------------------------------------------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------------------------------------------------
if [[ -t 1 ]]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; Z=$'\033[0m'; else B=""; G=""; Y=""; R=""; Z=""; fi
step() { echo; echo "${B}==> $*${Z}"; }
info() { echo "    $*"; }
ok()   { echo "    ${G}ok${Z} $*"; }
warn() { echo "    ${Y}warning:${Z} $*" >&2; }
die()  { echo "${R}error:${Z} $*" >&2; exit 1; }
trap '[[ $BASH_SUBSHELL -eq 0 ]] && echo "${R}Installer stopped at line $LINENO ($BASH_COMMAND). Fix the problem and re-run; the script is safe to repeat.${Z}" >&2' ERR

usage() {
  awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0"
  cat <<'EOF'

Options
  --host HOST            Address users will type to reach the panel (IP or name). Default: this server's primary IP.
                         Pass it explicitly behind NAT / on cloud VMs where the public IP is not on the machine.
  --domain DOMAIN        Serve the panel on DOMAIN over HTTPS with a Let's Encrypt certificate (DNS must already
                         point here and port 80/443 must be reachable). Needs --email.
  --email ADDRESS        Contact address for Let's Encrypt.
  --self-signed          HTTPS with a self-signed certificate for --host (browsers will warn).
  --http                 Plain HTTP on the panel's own port, no nginx (home network / testing only). Skips the question below.
  --hard-quota           Enforce each server's disk limit with its own size-limited ext4 filesystem (needs root, e2fsprogs, loop devices).
                         This is the default whenever the machine supports it; the installer says so in its plan.
  --no-hard-quota        Only check disk limits (a server is stopped when it is over its limit), never mount anything.
  --https                Direct mode (no nginx) with HTTPS on the panel port: a small built-in TLS front (service enderite-tls)
                         terminates TLS and forwards to the panel on loopback. Self-signed certificate for --host unless you pass
                         --tls-cert and --tls-key (PEM files; renew them in place and the front picks them up within a minute).
  --tls-cert FILE --tls-key FILE   Use your own certificate with --https (implies --https).
  --nginx                Put nginx in front (needed for HTTPS: --self-signed / --domain imply it). Without it a fresh
                         install is DIRECT: no nginx, the panel listens on its own port (default 8480, or the next free one),
                         plain HTTP, and nothing else on the server is touched.
  --no-nginx             Do not install nginx. The panel (127.0.0.1:3000) and API (127.0.0.1:4000) stay on loopback;
                         put your own reverse proxy in front and pass --public-url.
  --public-url URL       The exact URL users open (scheme://host[:port]). Required with --no-nginx.
  --admin-user NAME      First administrator (default: admin). Only used on a fresh install.
  --admin-password PW    Its password (>= 12 chars). Default: generated and printed once. Or set ENDERITE_ADMIN_PASSWORD.
  --build-from-source    Ignore the prebuilt artifacts of a release bundle and compile on this server.
  --source DIR           Install from this checkout instead of GitHub (auto-detected when run from a checkout).
  --repo URL --ref REF   Git repository and branch/tag to install (default: GitHub xii69/Enderite, main).
  --db-name N --db-user U   PostgreSQL database/role names (default: enderite).
  --redis-url URL        Use an existing Redis instead of configuring the system one.
  --yes, -y              Do not ask: take the recommended answer to every question (never a destructive one).
                         On a fresh install that includes "how should the panel be served?": HTTPS with a self-signed
                         certificate on the panel's own port (--https). Pass --domain or --http to choose otherwise.
                         Without a terminal, any question that needs an answer stops the installer instead.
  --check                Look at this server, print what the installer would do and which problems it found. Changes nothing.
  --api-port N --panel-port N --daemon-port N   Loopback ports for the API (4000), panel (3000), daemon (8443).
  --nginx-add            nginx already serves other sites: add Enderite as one more site (no default_server) on the
                         standard ports, answering only for --host/--domain.
  --http-port N --https-port N   Give Enderite its own nginx ports instead of 80/443.
  --update-url URL       Where signed releases are published (sets ENDERITE_UPDATE_URL for in-panel updates)
  --verify               Only run the health checks against an existing installation.
  --uninstall            Stop and remove services, nginx site and daemon binary. Keeps data, database and servers.
  --purge                With --uninstall: ALSO delete the database, configuration and ALL server data/containers
                         (asks you to type DELETE; with --yes it does not ask).
  --no-systemd           Do not touch systemd (for containers/tests). Services are not started.
  --node-only            Not a panel: install only Docker and the daemon so another panel can manage this machine
                         (runs install-node.sh; needs --panel URL --token TOKEN, see its --help).
  -h, --help             Show this help.
EOF
}

# A machine that only runs the daemon (no panel) is installed by its own, much smaller script.
for a in "$@"; do
  if [[ "$a" == --node-only ]]; then exec bash "$(dirname "${BASH_SOURCE[0]}")/install-node.sh" "$@"; fi
done

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:?}"; shift 2;;
    --hard-quota) HARD_QUOTA=1; shift;;
    --no-hard-quota) HARD_QUOTA=0; shift;;
    --https) DIRECT_TLS=1; SERVE_SET=1; shift;;
    --tls-cert) TLS_CERT_FILE="${2:?}"; DIRECT_TLS=1; SERVE_SET=1; shift 2;;
    --tls-key) TLS_KEY_FILE="${2:?}"; DIRECT_TLS=1; SERVE_SET=1; shift 2;;
    --domain) DOMAIN="${2:?}"; TLS_MODE=letsencrypt; WANT_NGINX=1; SERVE_SET=1; shift 2;;
    --email) EMAIL="${2:?}"; shift 2;;
    --self-signed) TLS_MODE=selfsigned; WANT_NGINX=1; SERVE_SET=1; shift;;
    --http) WANT_HTTP=1; SERVE_SET=1; shift;;
    --nginx) WANT_NGINX=1; SERVE_SET=1; shift;;
    --no-nginx) NO_NGINX=1; SERVE_SET=1; shift;;
    --public-url) PUBLIC_URL="${2:?}"; SERVE_SET=1; shift 2;;
    --admin-user) ADMIN_USER="${2:?}"; shift 2;;
    --admin-password) ADMIN_PASSWORD="${2:?}"; shift 2;;
    --source) SOURCE_DIR="${2:?}"; shift 2;;
    --build-from-source) FORCE_BUILD=1; shift;;
    --repo) REPO_URL="${2:?}"; shift 2;;
    --ref) REF="${2:?}"; shift 2;;
    --db-name) DB_NAME="${2:?}"; shift 2;;
    --db-user) DB_USER="${2:?}"; shift 2;;
    --redis-url) REDIS_URL_OVERRIDE="${2:?}"; shift 2;;
    --verify) ACTION=verify; shift;;
    --uninstall) ACTION=uninstall; shift;;
    --purge) PURGE=1; shift;;
    --yes|-y) CONFIRM=1; ASSUME_YES=1; shift;;
    --check) CHECK_ONLY=1; shift;;
    --api-port) OPT_API_PORT="${2:?}"; shift 2;;
    --panel-port) OPT_PANEL_PORT="${2:?}"; shift 2;;
    --daemon-port) OPT_DAEMON_PORT="${2:?}"; shift 2;;
    --http-port) OPT_HTTP_PORT="${2:?}"; WANT_NGINX=1; SERVE_SET=1; shift 2;;
    --https-port) OPT_HTTPS_PORT="${2:?}"; shift 2;;
    --nginx-add) OPT_NGINX_ADD=1; WANT_NGINX=1; SERVE_SET=1; shift;;
    --update-url) UPDATE_URL="${2:?}"; shift 2;;
    --no-systemd) NO_SYSTEMD=1; shift;;
    -h|--help) usage; exit 0;;
    *) die "unknown option: $1 (see --help)";;
  esac
done

[[ ${EUID} -eq 0 ]] || die "run as root: sudo $0 $*"
[[ $WANT_HTTP -eq 0 ]] || [[ $DIRECT_TLS -eq 0 && $WANT_NGINX -eq 0 && $NO_NGINX -eq 0 && -z "$TLS_MODE" ]] || die "--http cannot be combined with --https, --domain, --self-signed or nginx options"
[[ "$DB_NAME" =~ ^[a-z_][a-z0-9_]*$ && "$DB_USER" =~ ^[a-z_][a-z0-9_]*$ ]] || die "--db-name/--db-user must match [a-z_][a-z0-9_]*"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DEBIAN_FRONTEND=noninteractive

rand_hex() { openssl rand -hex "$1"; }
# Read KEY from a KEY=VALUE env file (first match, value verbatim).
envget() { [[ -f "$2" ]] && sed -n "s/^$1=//p" "$2" | head -n1 || true; }
sysd() { [[ $NO_SYSTEMD -eq 1 ]] || systemctl "$@"; }
have_systemd() { [[ $NO_SYSTEMD -eq 0 ]]; }

# ----------------------------------------------------------------------------------------------------------------
# Asking questions. Principle: the installer never changes something that belongs to another program without saying
# so first. Every question has a recommended answer that is never destructive; `--yes` takes it, and without a
# terminal a question that needs an answer stops the installer (with the reason) instead of guessing.
# ----------------------------------------------------------------------------------------------------------------
INTERACTIVE=0
if { : </dev/tty; } 2>/dev/null; then INTERACTIVE=1; fi
tty_read() { local v=""; IFS= read -r v </dev/tty || true; printf '%s' "$v"; }
problem() { # problem "what is wrong" "detail" ...
  echo >&2; echo "  ${Y}${B}Problem:${Z} $1" >&2; shift
  local l; for l in "$@"; do echo "    $l" >&2; done
}
no_answer_die() { die "a decision is needed (see above) but there is no terminal to ask on. Re-run in a terminal, or pass --yes to accept the recommended answer, or use the matching command-line option (see --help)."; }
choose() { # choose VAR default "option 1" "option 2" ...   (an option starting with "!" is risky: never chosen by --yes)
  local var="$1" def="$2"; shift 2
  local -a o=("$@"); local i t ans
  for i in "${!o[@]}"; do
    t="${o[$i]}"; [[ "$t" == '!'* ]] && t="${t#!} ${R}(risky)${Z}"
    printf '      %d) %s\n' $((i + 1)) "$t" >&2
  done
  if [[ $CHECK_ONLY -eq 1 ]]; then echo "    [check] would ask; the recommended answer is $def" >&2; printf -v "$var" '%s' "$def"; return 0; fi
  if [[ $ASSUME_YES -eq 1 ]]; then echo "    --yes: taking the recommended answer ($def)" >&2; printf -v "$var" '%s' "$def"; return 0; fi
  [[ $INTERACTIVE -eq 1 ]] || no_answer_die
  while :; do
    printf '    Your choice [%s]: ' "$def" >&2; ans="$(tty_read)"; ans="${ans:-$def}"
    if [[ "$ans" =~ ^[0-9]+$ ]] && (( ans >= 1 && ans <= ${#o[@]} )); then break; fi
    echo "    please type a number from 1 to ${#o[@]}" >&2
  done
  printf -v "$var" '%s' "$ans"
}
ask_text() { # ask_text VAR "prompt" default
  local var="$1" q="$2" def="$3" ans
  if [[ $CHECK_ONLY -eq 1 || $ASSUME_YES -eq 1 ]]; then printf -v "$var" '%s' "$def"; echo "    $q: using $def" >&2; return 0; fi
  [[ $INTERACTIVE -eq 1 ]] || no_answer_die
  printf '    %s [%s]: ' "$q" "$def" >&2; ans="$(tty_read)"; printf -v "$var" '%s' "${ans:-$def}"
}
confirm() { # confirm "question" [Y|N]; returns 0 for yes. --yes answers the default (so a risky N-default question is "no")
  local q="$1" d="${2:-Y}" a
  if [[ $CHECK_ONLY -eq 1 || $ASSUME_YES -eq 1 ]]; then [[ "$d" == Y ]]; return; fi
  [[ $INTERACTIVE -eq 1 ]] || no_answer_die
  while :; do
    printf '    %s [%s]: ' "$q" "$([[ "$d" == Y ]] && echo Y/n || echo y/N)" >&2; a="$(tty_read)"; a="${a:-$d}"
    case "$a" in [Yy]*) return 0;; [Nn]*) return 1;; esac
  done
}

# ----------------------------------------------------------------------------------------------------------------
# Looking at the server (read-only helpers)
# ----------------------------------------------------------------------------------------------------------------
port_free() { [[ -z "$(ss -H -ltn "sport = :$1" 2>/dev/null)" ]]; }
port_owner() { # "name pid user" of the program listening on TCP port $1 (empty when free)
  local line pid name usr=""
  line="$(ss -H -ltnp "sport = :$1" 2>/dev/null | head -n1)"; [[ -n "$line" ]] || return 0
  pid="$(sed -n 's/.*pid=\([0-9]*\).*/\1/p' <<<"$line" | head -n1)"
  name="$(sed -n 's/.*(("\([^"]*\)".*/\1/p' <<<"$line" | head -n1)"
  [[ -z "$pid" ]] || usr="$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
  echo "${name:-unknown} ${pid:-?} ${usr:-?}"
}
port_is_ours() { local o; o="$(port_owner "$1")"; [[ -n "$o" && "${o##* }" == "$USER_NAME" ]]; }
port_is_nginx() { local o; o="$(port_owner "$1")"; [[ "${o%% *}" == nginx ]]; }
next_free_port() { local p=$(($1 + 1)); while ! port_free "$p"; do p=$((p + 1)); done; echo "$p"; }
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1024 && $1 <= 65535 )); }
resolve_port() { # resolve_port VAR "what it is for": keeps the port when free (or already ours), otherwise asks for another
  local var="$1" label="$2" p o sugg ans
  p="${!var}"
  valid_port "$p" || die "$label port '$p' is not valid (use 1024-65535)"
  while ! port_free "$p"; do
    port_is_ours "$p" && break
    o="$(port_owner "$p")"; sugg="$(next_free_port "$p")"
    problem "TCP port $p, needed for the Enderite $label, is already in use by ${o:-another program}." \
      "Each port can serve one program only. Enderite's $label listens on 127.0.0.1 (not reachable from outside)."
    ask_text ans "Use this port instead" "$sugg"
    valid_port "$ans" || { echo "    '$ans' is not a valid port" >&2; ans="$sugg"; [[ $ASSUME_YES -eq 1 || $CHECK_ONLY -eq 1 ]] || continue; }
    p="$ans"
  done
  printf -v "$var" '%s' "$p"
}
redis_reply() { # raw reply to PING on 127.0.0.1:$1 (empty when nothing answers)
  local r=""
  { exec 9<>"/dev/tcp/127.0.0.1/$1"; } 2>/dev/null || return 0
  printf 'PING\r\n' >&9; IFS= read -r -t 2 r <&9 || true; exec 9>&- 9<&-
  printf '%s' "${r%$'\r'}"
}
pkg_installed() { dpkg -s "$1" >/dev/null 2>&1; }
PLAN=()
plan() { PLAN+=("$*"); }

# Previous choices are remembered so a plain re-run keeps the same setup.
CONF="$ETC/install.conf"
if [[ -f "$CONF" ]]; then
  prev() { sed -n "s/^$1=//p" "$CONF" | head -n1; }
  : "${HOST:=$(prev HOST)}"; : "${DOMAIN:=$(prev DOMAIN)}"; : "${EMAIL:=$(prev EMAIL)}"
  [[ -n "$TLS_MODE" ]] || TLS_MODE="$(prev TLS_MODE)"
  [[ -n "$PUBLIC_URL" ]] || PUBLIC_URL="$(prev PUBLIC_URL)"
  # an explicit --nginx/--domain/--self-signed/--http-port overrides a remembered "no nginx" (that is how a direct-mode install moves to a domain)
  [[ $NO_NGINX -eq 1 || $WANT_NGINX -eq 1 ]] || { [[ "$(prev NO_NGINX)" == 1 ]] && NO_NGINX=1; }
  [[ -n "$ADMIN_USER" ]] || ADMIN_USER="$(prev ADMIN_USER)"
  # DB names are only inherited when the caller did not pass them.
  [[ "$DB_NAME" != enderite || -z "$(prev DB_NAME)" ]] || DB_NAME="$(prev DB_NAME)"
  [[ "$DB_USER" != enderite || -z "$(prev DB_USER)" ]] || DB_USER="$(prev DB_USER)"
  [[ -n "$OPT_API_PORT" ]] || OPT_API_PORT="$(prev API_PORT)"
  [[ -n "$OPT_PANEL_PORT" ]] || OPT_PANEL_PORT="$(prev PANEL_PORT)"
  [[ -n "$OPT_DAEMON_PORT" ]] || OPT_DAEMON_PORT="$(prev DAEMON_PORT)"
  [[ -n "$OPT_HTTP_PORT" ]] || OPT_HTTP_PORT="$(prev HTTP_PORT)"
  [[ -n "$OPT_HTTPS_PORT" ]] || OPT_HTTPS_PORT="$(prev HTTPS_PORT)"
  NGX_STRATEGY="${NGX_STRATEGY:-$(prev NGX_STRATEGY)}"; REDIS_MODE="${REDIS_MODE:-$(prev REDIS_MODE)}"
  [[ -z "$(prev REDIS_PORT)" ]] || REDIS_PORT="$(prev REDIS_PORT)"; [[ -z "$(prev REDIS_DB)" ]] || REDIS_DB="$(prev REDIS_DB)"
  DISABLED_DEFAULT_SITE="$(prev DISABLED_DEFAULT_SITE)"; DISABLED_DEFAULT_SITE="${DISABLED_DEFAULT_SITE:-0}"
  UPDATE_URL="${UPDATE_URL:-$(prev UPDATE_URL)}"
  [[ $DIRECT_TLS -eq 1 || $WANT_NGINX -eq 1 ]] || { [[ "$(prev DIRECT_TLS)" == 1 ]] && DIRECT_TLS=1; }
  PANEL_INNER_PORT="$(prev PANEL_INNER_PORT)"
  # installs from before hard quotas existed keep soft limits until --hard-quota is given
  [[ -n "$HARD_QUOTA" ]] || HARD_QUOTA="$(prev HARD_QUOTA)"; [[ -n "$HARD_QUOTA" ]] || HARD_QUOTA=0
fi
[[ -z "$OPT_API_PORT" ]] || API_PORT="$OPT_API_PORT"; [[ -z "$OPT_PANEL_PORT" ]] || PANEL_PORT="$OPT_PANEL_PORT"
[[ -z "$OPT_DAEMON_PORT" ]] || DAEMON_PORT="$OPT_DAEMON_PORT"
[[ -z "$OPT_HTTP_PORT" ]] || HTTP_PORT="$OPT_HTTP_PORT"; [[ -z "$OPT_HTTPS_PORT" ]] || HTTPS_PORT="$OPT_HTTPS_PORT"
[[ "$NGX_STRATEGY" != fresh || $OPT_NGINX_ADD -eq 0 ]] || NGX_STRATEGY=add
# A fresh install with no option that says how to serve the panel asks once (re-runs keep the remembered choice and never ask).
FRESH=0; [[ -f "$CONF" || -f "$ETC/api.env" ]] || FRESH=1
if [[ $WANT_HTTP -eq 1 ]]; then
  [[ $FRESH -eq 1 ]] || warn "--http only matters on a fresh install; this run keeps the remembered setup (use --no-nginx --host ... to change it)"
fi
if [[ $FRESH -eq 1 && $SERVE_SET -eq 0 && "$ACTION" == install ]]; then
  echo >&2; echo "  ${B}How should people reach the panel?${Z}" >&2
  echo "    Passwords are typed into the panel, so on the internet it should be HTTPS (encrypted)." >&2
  echo "    You can change this later by running the installer again with another option (see --help)." >&2
  serve_def=2; [[ "$SERVE_DEFAULT" == selfsigned ]] || serve_def=3
  choose serve_ans "$serve_def" \
    "A domain name with a free Let's Encrypt certificate (best; the domain must already point at this server, ports 80 and 443 open; adds nginx)" \
    "HTTPS with a self-signed certificate on the panel's own port (encrypted; the browser warns once; no nginx, nothing else touched)" \
    "Plain HTTP on the panel's own port (home network only: passwords travel unencrypted; no nginx)"
  case "$serve_ans" in
    1)
      while [[ -z "$DOMAIN" ]]; do
        printf '    Domain name for the panel (for example panel.example.com): ' >&2; DOMAIN="$(tty_read)"; DOMAIN="${DOMAIN// /}"
        [[ -z "$DOMAIN" || "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || { echo "    '$DOMAIN' does not look like a domain name" >&2; DOMAIN=""; }
      done
      while [[ -z "$EMAIL" ]]; do
        printf "    E-mail address for Let's Encrypt (expiry notices only): " >&2; EMAIL="$(tty_read)"; EMAIL="${EMAIL// /}"
        [[ -z "$EMAIL" || "$EMAIL" == *@*.* ]] || { echo "    '$EMAIL' does not look like an e-mail address" >&2; EMAIL=""; }
      done
      TLS_MODE=letsencrypt; WANT_NGINX=1;;
    2) DIRECT_TLS=1;;
    *) ;;   # plain HTTP: the direct-mode default below
  esac
fi
# A fresh install is "direct" by default: no nginx, the panel itself listens on a port nobody else uses.
if [[ ! -f "$CONF" && ! -f "$ETC/api.env" && $WANT_NGINX -eq 0 && $NO_NGINX -eq 0 ]]; then NO_NGINX=1; fi
DIRECT=0; PANEL_BIND=127.0.0.1
if [[ $NO_NGINX -eq 1 && -z "$PUBLIC_URL" ]]; then
  DIRECT=1; PANEL_BIND=0.0.0.0
  [[ -n "$OPT_PANEL_PORT" ]] || PANEL_PORT=8480
fi
if [[ $DIRECT_TLS -eq 1 ]]; then
  [[ $DIRECT -eq 1 ]] || die "--https is the built-in HTTPS for direct mode (no nginx). With nginx use --self-signed or --domain instead."
  [[ -z "$TLS_CERT_FILE" && -z "$TLS_KEY_FILE" ]] || { [[ -r "$TLS_CERT_FILE" && -r "$TLS_KEY_FILE" ]] || die "--tls-cert and --tls-key must both be given and readable PEM files"; }
fi
# Direct mode always puts Enderite's own small front (service enderite-tls: HTTPS with --https, plain HTTP otherwise) on the
# public port and moves the panel to loopback. The front adds the visitor's address to X-Forwarded-For; the panel's own
# /api proxy does not, so without it the API would see every visitor as 127.0.0.1 (IP access policy and per-address
# sign-in limits would not work) and would believe an X-Forwarded-For header sent by the visitor.
FRONT=0
if [[ $DIRECT -eq 1 ]]; then FRONT=1; PANEL_BIND=127.0.0.1; else PANEL_INNER_PORT=""; fi
: "${TLS_MODE:=http}"; : "${ADMIN_USER:=admin}"

NODE_BIN=""

# ----------------------------------------------------------------------------------------------------------------
# Uninstall
# ----------------------------------------------------------------------------------------------------------------
do_uninstall() {
  local c dbn dbu servers size
  if [[ $PURGE -eq 1 && $CONFIRM -ne 1 && $INTERACTIVE -ne 1 ]]; then
    die "--purge deletes the database, configuration and ALL server data. There is no terminal to confirm on: nothing was changed; add --yes to confirm."
  fi
  dbn="$(sed -n 's/^DB_NAME=//p' "$CONF" 2>/dev/null | head -n1 || true)"; dbu="$(sed -n 's/^DB_USER=//p' "$CONF" 2>/dev/null | head -n1 || true)"
  dbn="${dbn:-$DB_NAME}"; dbu="${dbu:-$DB_USER}"
  servers="$(docker ps -aq --filter 'name=^enderite-' 2>/dev/null | wc -l | tr -d ' \n' || true)"; servers="${servers:-0}"
  size="$(du -sh "$DATA" 2>/dev/null | cut -f1 || echo '?')"
  echo; echo "${B}This will remove Enderite's services:${Z} enderite-api, enderite-panel, enderite-daemon$([[ -f /etc/systemd/system/enderite-redis.service ]] && echo ', enderite-redis'), and its nginx site (only the file Enderite wrote)."
  echo "It will ${B}keep${Z}: your Minecraft servers and data ($size in $DATA, $servers container(s)), the database '$dbn', $ETC, $OPT."
  echo "It never removes installed packages (PostgreSQL, Redis, Docker, nginx) or other programs' files."
  if [[ $PURGE -eq 1 ]]; then
    echo; echo "  ${R}${B}--purge also DELETES, permanently:${Z} database '$dbn' and role '$dbu', $ETC, $OPT, $TOOLS, $DATA ($size of server data), and $servers Minecraft container(s)."
    if [[ $CONFIRM -ne 1 ]]; then
      printf '  Type DELETE to confirm: ' >&2; c="$(tty_read)"; [[ "$c" == DELETE ]] || die "not confirmed. Nothing was changed."
    fi
  elif ! confirm "Remove the Enderite services now?" Y; then die "stopped at your request. Nothing was changed."; fi
  step "Stopping Enderite"
  if have_systemd; then systemctl disable --now enderite-updater.path 2>/dev/null || true; fi
  rm -f /etc/systemd/system/enderite-updater.path /etc/systemd/system/enderite-updater.service; rm -rf /usr/local/lib/enderite
  for u in enderite-tls enderite-panel enderite-api enderite-daemon enderite-quota enderite-redis; do
    if have_systemd; then systemctl disable --now "$u" 2>/dev/null || true; fi
    rm -f "/etc/systemd/system/$u.service"
  done
  have_systemd && systemctl daemon-reload || true
  rm -f /usr/local/bin/enderite-daemon
  # Only files that carry Enderite's own header are removed from nginx.
  local f
  for f in /etc/nginx/sites-enabled/enderite /etc/nginx/sites-available/enderite /etc/nginx/conf.d/enderite.conf; do
    if [[ -e "$f" ]] && { [[ -L "$f" ]] || grep -q 'Managed by scripts/install.sh' "$f" 2>/dev/null; }; then rm -f "$f"
    elif [[ -e "$f" ]]; then warn "$f was not written by Enderite and was left in place"; fi
  done
  if [[ "$(sed -n 's/^DISABLED_DEFAULT_SITE=//p' "$CONF" 2>/dev/null | head -n1)" == 1 && -e /etc/nginx/sites-available/default && ! -e /etc/nginx/sites-enabled/default ]]; then
    ln -s ../sites-available/default /etc/nginx/sites-enabled/default && info "nginx's default welcome page was switched back on"
  fi
  if have_systemd && systemctl is-active --quiet nginx 2>/dev/null; then nginx -t >/dev/null 2>&1 && systemctl reload nginx || warn "nginx configuration test failed after removing Enderite's site; check it with: nginx -t"; fi
  ok "services and nginx site removed (Minecraft containers, data, database and configuration were left in place)"
  if [[ $PURGE -eq 1 ]]; then
    step "Purging"
    if command -v docker >/dev/null 2>&1; then
      docker ps -aq --filter 'name=^enderite-' 2>/dev/null | xargs -r docker rm -f >/dev/null 2>&1 || true
      docker network ls -q --filter 'label=enderite.managed=true' | xargs -r docker network rm >/dev/null 2>&1 || true
    fi
    if command -v psql >/dev/null 2>&1 && runuser -u postgres -- psql -tAc "select 1" >/dev/null 2>&1; then
      runuser -u postgres -- psql -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS \"$dbn\"" -c "DROP ROLE IF EXISTS \"$dbu\"" >/dev/null || warn "could not drop role '$dbu' (other objects depend on it)"
      [[ ! -f "$(runuser -u postgres -- psql -tAc 'show hba_file' 2>/dev/null).enderite-backup" ]] || info "pg_hba.conf still contains the login line Enderite added (marked '# Added by the Enderite installer'); remove it if you like."
    fi
    # server data directories may be mounted quota filesystems: unmount them first or the directories cannot be removed
    if command -v findmnt >/dev/null 2>&1; then
      while read -r mp; do [[ -z "$mp" ]] || umount "$mp" 2>/dev/null || umount -l "$mp" 2>/dev/null || true; done < <(findmnt -rn -o TARGET | grep "^$DATA/servers/" || true)
    fi
    rm -rf "$ETC" "$OPT" "$OPT.prev" "$OPT.prev-etc" "$SRC_CLONE" "$DATA" "$TOOLS" /etc/nginx/enderite-tls
    id "$USER_NAME" >/dev/null 2>&1 && userdel "$USER_NAME" 2>/dev/null || true
    ok "purged"
  fi
  exit 0
}

# ----------------------------------------------------------------------------------------------------------------
# Verify
# ----------------------------------------------------------------------------------------------------------------
as_app() { ( set -a; . "$ETC/api.env"; set +a; cd "$OPT/apps/api"; runuser -u "$USER_NAME" --preserve-environment -- "$@" ); }

wait_http() { # url, seconds
  local i; for ((i = 0; i < $2; i++)); do curl -fsS -o /dev/null -m 3 "$1" 2>/dev/null && return 0; sleep 1; done; return 1
}

do_verify() {
  step "Health checks"
  local fail=0
  [[ -f "$ETC/api.env" ]] || die "no installation found ($ETC/api.env is missing)"
  if wait_http "http://127.0.0.1:$API_PORT/api/v1/health" 60; then
    ok "API healthy (database and Redis reachable): $(curl -fsS -m 3 "http://127.0.0.1:$API_PORT/api/v1/health" | tr -d '\n' | cut -c1-120)"
  else warn "API did not become healthy: journalctl -u enderite-api -n 50"; fail=1; fi
  local pp="${PANEL_INNER_PORT:-$PANEL_PORT}"; [[ $FRONT -eq 1 ]] || pp="$PANEL_PORT"
  if wait_http "http://127.0.0.1:$pp/login" 60; then ok "panel answers on 127.0.0.1:$pp"; else warn "panel did not answer: journalctl -u enderite-panel -n 50"; fail=1; fi
  if [[ "$HARD_QUOTA" == 1 ]]; then
    if /usr/local/bin/enderite-daemon quota-ping >/dev/null 2>&1; then ok "quota service answers (hard disk limits active)"; else warn "quota service is not answering: journalctl -u enderite-quota -n 50"; fail=1; fi
  fi
  if [[ $DIRECT_TLS -eq 1 ]]; then
    local code; code="$(curl -ks -o /dev/null -m 8 -w '%{http_code}' "https://127.0.0.1:$PANEL_PORT/login" || true)"
    if [[ "$code" == 200 ]]; then ok "HTTPS front answers on port $PANEL_PORT (https://127.0.0.1:$PANEL_PORT/login -> 200)"; else warn "HTTPS front returned HTTP $code: journalctl -u enderite-tls -n 50"; fail=1; fi
  elif [[ $FRONT -eq 1 ]]; then
    local code; code="$(curl -s -o /dev/null -m 8 -w '%{http_code}' "http://127.0.0.1:$PANEL_PORT/login" || true)"
    if [[ "$code" == 200 ]]; then ok "front answers on port $PANEL_PORT (http://127.0.0.1:$PANEL_PORT/login -> 200)"; else warn "front returned HTTP $code: journalctl -u enderite-tls -n 50"; fail=1; fi
  fi
  if node_out="$(as_app "${NODE_BIN:-node}" dist/cli.js check-nodes 2>&1)"; then ok "daemon reachable over pinned TLS with signed requests"; echo "$node_out" | sed 's/^/       /'
  else warn "daemon check failed:"; echo "$node_out" | sed 's/^/       /' >&2; fail=1; fi
  if [[ $NO_NGINX -eq 0 ]] && command -v nginx >/dev/null 2>&1; then
    local scheme=http; [[ "$TLS_MODE" == http ]] || scheme=https
    # Ask for Enderite's own site by name: with other nginx sites present, a bare 127.0.0.1 request lands on one of those.
    local vh="${DOMAIN:-$HOST}" vport="$HTTP_PORT"; [[ "$scheme" == http ]] || vport="$HTTPS_PORT"
    local -a res=(); [[ -n "$vh" ]] && res=(--resolve "$vh:$vport:127.0.0.1")
    local url="$scheme://${vh:-127.0.0.1}:$vport"
    local code; code="$(curl -ks "${res[@]}" -o /dev/null -m 5 -w '%{http_code}' "$url/login" || true)"
    if [[ "$code" == 200 ]]; then ok "nginx serves the panel ($url/login -> 200)"; else warn "nginx check returned HTTP $code"; fail=1; fi
    code="$(curl -ks "${res[@]}" -o /dev/null -m 5 -w '%{http_code}' "$url/api/v1/health" || true)"
    if [[ "$code" == 200 ]]; then ok "nginx proxies the API ($url/api/v1/health -> 200)"; else warn "nginx API check returned HTTP $code"; fail=1; fi
  fi
  return $fail
}

[[ "$ACTION" == uninstall ]] && do_uninstall
if [[ "$ACTION" == verify ]]; then
  NODE_BIN="$(command -v node || true)"
  # Re-read nginx choice from install.conf (already loaded above)
  if do_verify; then exit 0; else exit 1; fi
fi

# ----------------------------------------------------------------------------------------------------------------
# Pre-flight
# ----------------------------------------------------------------------------------------------------------------
step "Pre-flight checks"
command -v apt-get >/dev/null || die "this installer needs an apt-based distribution (Ubuntu/Debian)"
. /etc/os-release
case "${ID}:${VERSION_ID}" in
  ubuntu:22.04|ubuntu:24.04|ubuntu:25.*) ok "OS: $PRETTY_NAME";;
  *) warn "$PRETTY_NAME is not a tested target (Ubuntu 22.04/24.04); continuing";;
esac
[[ "$(uname -m)" =~ ^(x86_64|aarch64)$ ]] || die "unsupported CPU architecture $(uname -m)"
mem_mb=$(awk '/MemTotal|SwapTotal/{s+=$2} END{print int(s/1024)}' /proc/meminfo)
(( mem_mb >= 1800 )) || warn "only ${mem_mb} MiB RAM+swap: building the panel needs about 2 GiB. Add swap (fallocate -l 2G /swapfile && mkswap /swapfile && swapon /swapfile) if the build is killed."
free_mb=$(df -Pm / | awk 'NR==2{print $4}')
(( free_mb >= 4096 )) || warn "only ${free_mb} MiB free on /; at least 4 GiB is recommended (more for Minecraft servers)"
if have_systemd; then
  [[ -d /run/systemd/system ]] || die "systemd is not running. Use --no-systemd only for tests/containers."
fi
if [[ "$TLS_MODE" == letsencrypt ]]; then
  [[ -n "$DOMAIN" && -n "$EMAIL" ]] || die "--domain requires --email"
  [[ $NO_NGINX -eq 0 ]] || die "--domain cannot be combined with --no-nginx"
  if [[ -z "${ENDERITE_SKIP_LE_PREFLIGHT:-}" && -x "$HERE/le-preflight.sh" ]]; then
    step "Let's Encrypt pre-flight"
    rc=0; "$HERE/le-preflight.sh" "$DOMAIN" "$EMAIL" || rc=$?
    case "$rc" in
      0) ;;
      2) confirm "The checks above raised warnings. Request the certificate anyway?" N || die "stopped at your request. Fix the warnings above (or use --https for self-signed HTTPS) and re-run.";;
      *) die "Let's Encrypt would reject this setup (see FAIL above). Nothing was changed. Fix it and re-run, or re-run with --https for self-signed HTTPS on the panel's own port.";;
    esac
  fi
fi
[[ $DIRECT -eq 0 || "$TLS_MODE" == http ]] || die "HTTPS needs nginx in front: add --nginx, or use --https for the built-in HTTPS without nginx"
if [[ -z "$HOST" ]]; then
  HOST="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1 || true)"
  [[ -n "$HOST" ]] || HOST="$(hostname -I 2>/dev/null | awk '{print $1}')"
  [[ -n "$HOST" ]] || die "could not detect this server's address; pass --host"
  info "panel address: $HOST (override with --host if users reach this server by another address)"
fi
[[ "$TLS_MODE" != letsencrypt ]] || HOST="$DOMAIN"

# ----------------------------------------------------------------------------------------------------------------
# What is already on this server? Everything in this section only looks; nothing is changed until the plan is accepted.
# ----------------------------------------------------------------------------------------------------------------
# Node.js, Go and pnpm that this installer has to download live in $TOOLS; the system's own copies are never replaced.
export PATH="$TOOLS/node/bin:$TOOLS/go/bin:$TOOLS/pnpm/node_modules/.bin:$PATH"
step "Looking at this server"
API_ENV="$ETC/api.env"
OURS=0; [[ -f "$CONF" || -f "$API_ENV" ]] && OURS=1
if [[ $OURS -eq 1 ]]; then info "an Enderite installation was found ($ETC): this run updates it and keeps your choices"; fi

# --- ports for the three loopback services ---
resolve_port API_PORT "API"
resolve_port PANEL_PORT "panel"
resolve_port DAEMON_PORT "daemon"
if [[ $FRONT -eq 1 ]]; then
  # the panel's own (loopback) port behind the front; kept across re-runs while still ours or free
  if [[ -z "$PANEL_INNER_PORT" ]] || ! { port_free "$PANEL_INNER_PORT" || port_is_ours "$PANEL_INNER_PORT"; } || [[ "$PANEL_INNER_PORT" == "$PANEL_PORT" ]]; then
    PANEL_INNER_PORT="$(next_free_port "$PANEL_PORT")"
  fi
  [[ "$PANEL_INNER_PORT" != "$API_PORT" && "$PANEL_INNER_PORT" != "$DAEMON_PORT" ]] || PANEL_INNER_PORT="$(next_free_port "$PANEL_INNER_PORT")"
fi
[[ "$API_PORT" != "$PANEL_PORT" && "$API_PORT" != "$DAEMON_PORT" && "$PANEL_PORT" != "$DAEMON_PORT" ]] || die "the API, panel and daemon ports must all differ ($API_PORT/$PANEL_PORT/$DAEMON_PORT)"
if [[ $DIRECT -eq 1 ]]; then ok "ports: panel $PANEL_PORT (all interfaces, this is the address users open), API $API_PORT and daemon $DAEMON_PORT (127.0.0.1 only)"
else ok "ports: API $API_PORT, panel $PANEL_PORT, daemon $DAEMON_PORT (all on 127.0.0.1)"; fi

# --- things that belong to someone else and are in our way ---
if [[ $OURS -eq 0 ]]; then
  # a run that failed part-way leaves this marker (written with the user and directories), so repeating it is not a clash
  if getent passwd "$USER_NAME" >/dev/null && [[ ! -f "$ETC/.install-started" ]]; then
    problem "A system user named '$USER_NAME' already exists, but Enderite is not installed here." \
      "It may be left over from an earlier attempt, or belong to another program (home: $(getent passwd "$USER_NAME" | cut -d: -f6))."
    choose c 2 "Stop, so you can look at the user first" "Reuse it for Enderite (it will be added to the docker group and own $DATA)"
    [[ "$c" == 2 ]] || die "stopped at your request"
  fi
  if [[ -d "$OPT" && -n "$(ls -A "$OPT" 2>/dev/null)" && ! -f "$OPT/.enderite-managed" ]]; then
    problem "The directory $OPT already contains files that Enderite did not put there." \
      "Installing synchronises this directory with the Enderite code, which DELETES everything else in it." "Found: $(ls -A "$OPT" | head -n5 | tr '\n' ' ')"
    choose c 1 "Stop, so you can move or rename that directory (recommended)" "!Replace its contents with Enderite (everything in it is deleted)"
    [[ "$c" == 2 ]] || die "stopped at your request. Move $OPT away and re-run."
  fi
  if [[ -d "$DATA" && -n "$(ls -A "$DATA" 2>/dev/null)" && ! -f "$ETC/.install-started" ]]; then
    problem "The data directory $DATA already contains files, but Enderite is not installed here." "Found: $(ls -A "$DATA" | head -n5 | tr '\n' ' ')"
    choose c 1 "Stop, so you can check what it is (recommended)" "Use it anyway (Enderite will create its own subdirectories and leave the rest alone)"
    [[ "$c" == 2 ]] || die "stopped at your request"
  fi
  for u in enderite-api enderite-panel enderite-daemon enderite-redis; do
    if [[ -f "/etc/systemd/system/$u.service" ]]; then
      problem "The systemd unit /etc/systemd/system/$u.service already exists and was not written by this installer."
      choose c 1 "Stop, so you can check it (recommended)" "!Overwrite it"
      [[ "$c" == 2 ]] || die "stopped at your request"
    fi
  done
fi

# --- Redis ---
decide_redis() {
  if [[ -n "$REDIS_URL_OVERRIDE" ]]; then REDIS_MODE=external; return 0; fi
  if [[ -f "$API_ENV" && -n "$(envget REDIS_URL "$API_ENV")" ]]; then REDIS_MODE="${REDIS_MODE:-keep}"; return 0; fi
  local pre="${ENDERITE_PRE_REDIS:-}" why="" c
  # An earlier run of this installer that stopped part-way installed the Redis package itself: nobody else uses that Redis,
  # so it is not "already on this server" and the plain fresh-install choice (secure the system Redis) still applies.
  if [[ -z "$pre" && -f "$REDIS_MARK" ]]; then REDIS_MODE=system; return 0; fi
  if [[ -z "$pre" ]]; then if command -v "$REDIS_BIN" >/dev/null 2>&1 || pkg_installed redis-server; then pre=1; else pre=0; fi; fi
  [[ "$pre" != 1 ]] || why="the Redis package is installed"
  if ! port_free 6379; then why="${why:+$why and }$(port_owner 6379 | cut -d' ' -f1) is listening on port 6379"; fi
  if [[ -z "$why" ]]; then REDIS_MODE=system; return 0; fi
  REDIS_PORT="$(next_free_port 6389)"
  problem "Redis is already on this server ($why), perhaps used by other programs." \
    "Enderite normally secures the system Redis with a password and restarts it: that would break every program that uses it without a password."
  choose c 1 \
    "Run a separate private Redis just for Enderite on 127.0.0.1:$REDIS_PORT (recommended; the existing Redis is not touched)" \
    "Share the existing Redis on port 6379 exactly as it is: Enderite uses its database number 5 (no configuration change, but it shares the server)" \
    "!Add a password to the existing Redis and restart it (programs that connect without that password will stop working)" \
    "Stop"
  case "$c" in 1) REDIS_MODE=dedicated;; 2) REDIS_MODE=shared; REDIS_DB=5; REDIS_PORT=6379;; 3) REDIS_MODE=system;; 4) die "stopped at your request";; esac
}
decide_redis

# --- nginx ---
nginx_other_sites() { # one line per nginx site that is not ours and not the stock welcome page
  local f b real
  for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
    [[ -e "$f" ]] || continue; b="${f##*/}"
    [[ "$b" == enderite || "$b" == enderite.conf ]] && continue
    real="$(readlink -f "$f")"
    if [[ "$b" == default ]] && grep -qE 'index\.nginx-debian\.html|Welcome to nginx' "$real" 2>/dev/null; then continue; fi
    echo "$b ($(grep -hoE 'server_name[^;]+' "$real" 2>/dev/null | sed 's/server_name *//' | head -n3 | tr '\n' ' ' | sed 's/ *$//'))"
  done
}
decide_nginx() {
  if [[ $NO_NGINX -eq 1 ]]; then NGX_STRATEGY=none; return 0; fi
  if [[ -n "$NGX_STRATEGY" && $OURS -eq 1 && $OPT_NGINX_ADD -eq 0 && -z "$OPT_HTTP_PORT" ]]; then return 0; fi   # a re-run keeps its earlier choice
  local pre="${ENDERITE_PRE_NGINX:-}" others clash="" p c sites_txt
  if [[ -z "$pre" ]]; then if command -v nginx >/dev/null 2>&1; then pre=1; else pre=0; fi; fi
  others="$(nginx_other_sites)"
  for p in 80 $([[ "$TLS_MODE" == http ]] || echo 443); do
    if ! port_free "$p" && ! port_is_nginx "$p"; then clash="$clash $p ($(port_owner "$p" | cut -d' ' -f1))"; fi
  done
  if [[ -n "$OPT_HTTP_PORT$OPT_HTTPS_PORT" && ( "$HTTP_PORT" != 80 || "$HTTPS_PORT" != 443 ) ]]; then NGX_STRATEGY=port
  elif [[ $OPT_NGINX_ADD -eq 1 ]]; then NGX_STRATEGY=add
  elif [[ -z "$others" && -z "$clash" ]]; then
    NGX_STRATEGY=fresh
    if [[ "$pre" == 0 ]]; then
      # nginx is installed by this run: its package switches on a welcome page that also claims port 80 as the default server,
      # which nginx would refuse next to Enderite's site. Nobody uses that page yet, so it is switched off without asking.
      DISABLED_DEFAULT_SITE=1
    elif [[ -e /etc/nginx/sites-enabled/default ]]; then
      info "nginx is installed and only serves its default welcome page."
      confirm "Disable that default page so Enderite can answer on port 80? (the file stays in /etc/nginx/sites-available and is restored on uninstall)" Y || die "stopped at your request. Use --nginx-add to add Enderite next to it."
      DISABLED_DEFAULT_SITE=1
    fi
  else
    sites_txt="${others:+nginx already serves: $(echo "$others" | tr '\n' ';' | sed 's/;$//')}"
    problem "${sites_txt:-Port${clash% *} is already in use}${clash:+${others:+ — and }$([[ -n "$clash" ]] && echo "port$clash is used by another program")}." \
      "Enderite's normal setup claims ports 80/443 as the default site and disables nginx's default page, which would break existing sites."
    local -a labels=() keys=()
    if [[ -z "$clash" ]]; then
      labels+=("Add Enderite as one more nginx site on the standard ports, answering only to the name '$HOST' (recommended; your other sites are not changed)"); keys+=(add)
    fi
    labels+=("Give Enderite its own ports ($([[ "$HTTP_PORT" == 80 ]] && echo 8080 || echo "$HTTP_PORT") for http, $([[ "$HTTPS_PORT" == 443 ]] && echo 9443 || echo "$HTTPS_PORT") for https): nothing about your existing sites changes"); keys+=(port)
    labels+=("Leave nginx alone: I will put the panel behind my own proxy (a ready-to-use nginx snippet is written to $ETC/nginx-enderite.conf.example)"); keys+=(none)
    labels+=("Stop"); keys+=(stop)
    choose c 1 "${labels[@]}"
    NGX_STRATEGY="${keys[$((c - 1))]}"
  fi
  case "$NGX_STRATEGY" in
    stop) die "stopped at your request";;
    add)
      ask_text HOST "Host name (or IP) users will type for the panel" "$HOST"
      if grep -rqsw --exclude='enderite*' -- "$HOST" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null; then
        die "another nginx site already answers to '$HOST'. Pick a different name with --host (a subdomain such as panel.$HOST works well)."
      fi;;
    port)
      [[ "$TLS_MODE" != letsencrypt ]] || die "Let's Encrypt needs ports 80/443, which are not available to Enderite here. Use --self-signed, or --nginx-add with a domain on the standard ports."
      [[ "$HTTP_PORT" != 80 ]] || HTTP_PORT=8080; [[ "$HTTPS_PORT" != 443 ]] || HTTPS_PORT=9443
      resolve_port HTTP_PORT "web (http) port"; [[ "$TLS_MODE" == http ]] || resolve_port HTTPS_PORT "web (https) port";;
    none)
      NO_NGINX=1
      if [[ -z "$PUBLIC_URL" ]]; then
        ask_text PUBLIC_URL "Address users will open (scheme://host[:port])" "$([[ "$TLS_MODE" == http ]] && echo http || echo https)://$HOST"
      fi;;
  esac
}
decide_nginx
[[ "$TLS_MODE" != letsencrypt || $NO_NGINX -eq 0 ]] || die "--domain cannot be combined with --no-nginx"

# --- PostgreSQL: never reuse another program's role or database without asking ---
PG_PORT=5432
pg() { runuser -u postgres -- psql -v ON_ERROR_STOP=1 -X -q "$@"; }
DB_RESOLVED=0
resolve_db() {
  [[ $DB_RESOLVED -eq 0 && ! -f "$API_ENV" ]] || return 0
  pg -tAc "select 1" >/dev/null 2>&1 || return 0   # PostgreSQL is not installed/running yet: asked again once it is
  DB_RESOLVED=1
  PG_PORT="$(pg -tAc 'show port' 2>/dev/null || echo 5432)"
  local r d c nn="enderite_panel" n=1 what=""
  r="$(pg -tAc "select 1 from pg_roles where rolname='$DB_USER'")"; d="$(pg -tAc "select 1 from pg_database where datname='$DB_NAME'")"
  [[ "$r" == 1 || "$d" == 1 ]] || return 0
  while [[ -n "$(pg -tAc "select 1 from pg_roles where rolname='$nn' union select 1 from pg_database where datname='$nn'")" ]]; do n=$((n + 1)); nn="enderite_panel$n"; done
  [[ "$r" == 1 ]] && what="a role named '$DB_USER'"
  [[ "$d" == 1 ]] && what="${what:+$what and }a database named '$DB_NAME'"
  problem "PostgreSQL already has $what, which this installer did not create." \
    "Enderite needs its own database and login role. Reusing someone else's would mean changing the role's password and writing tables into it."
  choose c 1 \
    "Create a separate role and database named '$nn' for Enderite (recommended; nothing existing is touched)" \
    "!Use the existing ones: sets a NEW PASSWORD on role '$DB_USER' (other programs using it lose access) and creates Enderite's tables inside database '$DB_NAME'" \
    "Stop"
  case "$c" in 1) DB_USER="$nn"; DB_NAME="$nn";; 3) die "stopped at your request";; esac
}
resolve_db

# Public origin: must be exactly what the browser shows, because the API checks Origin/CSRF against it.
if [[ $DIRECT -eq 1 && $DIRECT_TLS -eq 1 ]]; then ORIGIN="https://$HOST:$PANEL_PORT"
elif [[ $DIRECT -eq 1 ]]; then ORIGIN="http://$HOST:$PANEL_PORT"
elif [[ $NO_NGINX -eq 1 ]]; then ORIGIN="${PUBLIC_URL%/}"
elif [[ "$TLS_MODE" == http ]]; then ORIGIN="http://$HOST$([[ "$HTTP_PORT" == 80 ]] || echo ":$HTTP_PORT")"
else ORIGIN="https://$HOST$([[ "$HTTPS_PORT" == 443 ]] || echo ":$HTTPS_PORT")"; fi
COOKIE_SECURE=false; [[ "$ORIGIN" == https://* ]] && COOKIE_SECURE=true

# ----------------------------------------------------------------------------------------------------------------
# The plan: exactly what will be installed or changed. Nothing has been touched yet.
# ----------------------------------------------------------------------------------------------------------------
# Only packages that are missing are installed; installed ones are left alone (never upgraded or restarted by us).
# A release bundle (see scripts/release.sh) carries the compiled API, panel and daemon: nothing is compiled on this server.
detect_prebuilt() {
  local d="$SOURCE_DIR"
  [[ -n "$d" ]] || { [[ -f "$HERE/../pnpm-workspace.yaml" ]] && d="$(cd "$HERE/.." && pwd)"; }
  [[ -n "$d" && $FORCE_BUILD -eq 0 && -f "$d/PREBUILT" && -f "$d/apps/api/dist/main.js" && -f "$d/apps/panel/.next/BUILD_ID" ]] || return 1
  case "$(uname -m)" in x86_64) PB_ARCH=amd64;; aarch64) PB_ARCH=arm64;; *) return 1;; esac
  [[ -f "$d/dist/enderite-daemon-linux-$PB_ARCH" ]] || return 1
  PREBUILT=1
}
detect_prebuilt || true
want=(ca-certificates curl gnupg jq openssl rsync git python3 make g++ iproute2 xz-utils)
if ! pkg_installed postgresql && ! command -v postgres >/dev/null 2>&1 && ! compgen -G '/usr/lib/postgresql/*/bin/postgres' >/dev/null; then want+=(postgresql); fi
case "$REDIS_MODE" in system|dedicated) pkg_installed redis-server || command -v "$REDIS_BIN" >/dev/null 2>&1 || want+=(redis-server);; esac
command -v docker >/dev/null 2>&1 || want+=(docker.io)   # an existing Docker (docker-ce, static ...) is used as it is
[[ $NO_NGINX -eq 1 || "$NGX_STRATEGY" == none ]] || command -v nginx >/dev/null 2>&1 || want+=(nginx)
[[ "$TLS_MODE" != letsencrypt ]] || want+=(certbot python3-certbot-nginx)
PKGS_MISSING=()
for p in "${want[@]}"; do pkg_installed "$p" || PKGS_MISSING+=("$p"); done
quota_capable() { [[ $EUID -eq 0 ]] && have_systemd && command -v mkfs.ext4 >/dev/null 2>&1 && command -v e2fsck >/dev/null 2>&1 && command -v resize2fs >/dev/null 2>&1 && command -v mount >/dev/null 2>&1 && [[ -e /dev/loop-control ]]; }
if [[ -z "$HARD_QUOTA" ]]; then if quota_capable; then HARD_QUOTA=1; else HARD_QUOTA=0; fi; fi
[[ "$HARD_QUOTA" != 1 ]] || quota_capable || die "--hard-quota needs systemd, root, e2fsprogs (mkfs.ext4, e2fsck, resize2fs) and loop devices (/dev/loop-control). Install e2fsprogs or use --no-hard-quota."
echo; echo "${B}Plan${Z}"
if [[ $OURS -eq 1 ]]; then plan "Update the existing Enderite installation (secrets, database, servers and your earlier choices are kept)."; fi
if (( ${#PKGS_MISSING[@]} )); then plan "Install these missing system packages: ${PKGS_MISSING[*]} (installed packages are not upgraded or restarted)."
else plan "No system packages are needed."; fi
node_present() { command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)'; }
[[ -x "$TOOLS/node/bin/node" ]] || node_present || plan "Download Node.js $NODE_MAJOR (checksum-verified) into a private folder, $TOOLS/node. The system's Node.js is never replaced."
[[ $PREBUILT -eq 1 ]] || [[ -x "$TOOLS/go/bin/go" ]] || command -v go >/dev/null 2>&1 || plan "Download Go (checksum-verified, only to compile the daemon) into $TOOLS/go."
plan "Install pnpm $PNPM_VERSION into $TOOLS/pnpm (not globally)."
[[ $OURS -eq 1 ]] || plan "Create the system user '$USER_NAME' (no login) and add it to the 'docker' group: it needs Docker to run Minecraft servers, which is root-equivalent power on this machine."
plan "Create PostgreSQL role '$DB_USER' and database '$DB_NAME' (existing databases are not touched)."
case "$REDIS_MODE" in
  system) plan "Secure the system Redis with a password and restart it.";;
  dedicated) plan "Run a separate private Redis for Enderite on 127.0.0.1:$REDIS_PORT (service enderite-redis); the existing Redis is untouched.";;
  shared) plan "Use the existing Redis on 127.0.0.1:6379 unchanged (database $REDIS_DB).";;
  external) plan "Use the Redis you named with --redis-url (not reconfigured).";;
esac
if [[ "$HARD_QUOTA" == 1 ]]; then plan "Hard disk limits: each server's data directory becomes a size-limited ext4 filesystem (a sparse image below $DATA/quota, mounted on the server's directory by the root service enderite-quota). Writes beyond the limit fail immediately. Existing servers are moved into their image the next time they start (this copies their files once). Opt out with --no-hard-quota."
else plan "Disk limits stay soft: a server over its limit is stopped within about 20 seconds (hard limits need systemd, root, e2fsprogs and loop devices; see --hard-quota)."; fi
if [[ $DIRECT -eq 1 && $DIRECT_TLS -eq 1 ]]; then plan "No nginx: HTTPS on TCP port $PANEL_PORT through Enderite's own TLS front (service enderite-tls, $([[ -n "$TLS_CERT_FILE" ]] && echo "your certificate" || echo "self-signed certificate for $HOST")); the panel itself moves to 127.0.0.1:$PANEL_INNER_PORT. Nothing else on this server is reconfigured."
elif [[ $DIRECT -eq 1 ]]; then plan "No nginx: the panel answers on TCP port $PANEL_PORT (plain HTTP, all interfaces) through Enderite's own small front (service enderite-tls), which passes each visitor's real address on; the panel itself moves to 127.0.0.1:$PANEL_INNER_PORT. Nothing else on this server is reconfigured."
fi
case "$NGX_STRATEGY" in
  fresh) plan "Configure nginx: Enderite serves the panel on port 80$([[ "$TLS_MODE" == http ]] || echo "/443") ($TLS_MODE)$([[ $DISABLED_DEFAULT_SITE -eq 1 ]] && echo ", the default welcome page is disabled").";;
  add) plan "Add one nginx site file for '$HOST' on ports 80$([[ "$TLS_MODE" == http ]] || echo "/443"), no default_server. Other nginx sites are not modified; the configuration is tested first and removed again if nginx rejects it.";;
  port) plan "Add one nginx site file on its own port $HTTP_PORT$([[ "$TLS_MODE" == http ]] || echo "/$HTTPS_PORT"). Other nginx sites are not modified.";;
  none) [[ $DIRECT -eq 1 ]] || plan "Leave nginx alone. A ready-to-use proxy snippet is written to $ETC/nginx-enderite.conf.example; the panel is reached at $ORIGIN through your own proxy.";;
esac
UFW_OPEN=0; UFW_PORTS=""; FW_KIND=""
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then FW_KIND=ufw
elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then FW_KIND=firewalld; fi
if [[ -n "$FW_KIND" ]] && { [[ "$NGX_STRATEGY" != none ]] || [[ $DIRECT -eq 1 ]]; }; then
  UFW_PORTS="$HTTP_PORT"; [[ "$TLS_MODE" == http ]] || UFW_PORTS="$UFW_PORTS $HTTPS_PORT"
  [[ $DIRECT -eq 0 ]] || UFW_PORTS="$PANEL_PORT"
  echo; echo "  The firewall ($FW_KIND) is active, so browsers cannot reach the panel until its port is opened."
  if confirm "Open TCP port(s) ${UFW_PORTS// /, } in $FW_KIND for the panel? (Minecraft ports are never opened automatically)" Y; then UFW_OPEN=1
    plan "Open TCP port(s) ${UFW_PORTS// /, } in $FW_KIND."; else plan "Leave $FW_KIND alone (open ${UFW_PORTS// /, } yourself if you want the panel reachable)."; fi
fi
plan "Build the API, panel and daemon in $OPT and run database migrations."
plan "Install systemd services: enderite-api, enderite-panel, enderite-daemon$([[ "$REDIS_MODE" == dedicated ]] && echo ", enderite-redis")."
for l in "${PLAN[@]}"; do echo "  - $l"; done
if [[ $CHECK_ONLY -eq 1 ]]; then echo; echo "${B}--check: nothing was changed.${Z}"; exit 0; fi
if [[ $ASSUME_YES -eq 0 && $INTERACTIVE -eq 1 ]]; then echo; confirm "Go ahead with this plan?" Y || die "stopped at your request. Nothing was changed."; fi

# ----------------------------------------------------------------------------------------------------------------
# Packages
# ----------------------------------------------------------------------------------------------------------------
step "Installing system packages"
if (( ${#PKGS_MISSING[@]} == 0 )); then ok "everything needed is already installed"
else
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends --no-upgrade "${PKGS_MISSING[@]}" >/dev/null
  ok "installed: ${PKGS_MISSING[*]}"
  # Remember that the Redis package came from us, so a re-run after a failed install does not mistake it for someone else's.
  if [[ "$REDIS_MODE" == system ]] && printf '%s\n' "${PKGS_MISSING[@]}" | grep -qx redis-server; then install -d -m 0755 "$(dirname "$REDIS_MARK")"; install -m 0644 /dev/null "$REDIS_MARK"; fi
  # A Redis package installed only so we can run our own instance must not also start the system one.
  if [[ "$REDIS_MODE" == dedicated ]] && printf '%s\n' "${PKGS_MISSING[@]}" | grep -qx redis-server && have_systemd; then systemctl disable --now redis-server >/dev/null 2>&1 || true; fi
fi
if have_systemd; then
  svcs=(docker postgresql); [[ "$REDIS_MODE" != system ]] || svcs+=("$REDIS_SVC")
  for sv in "${svcs[@]}"; do systemctl is-active --quiet "$sv" || systemctl enable --now "$sv" >/dev/null 2>&1 || warn "could not start $sv (systemctl status $sv)"; done
fi
docker info >/dev/null 2>&1 || warn "docker is installed but not answering yet"

# --- Node.js >= 22 (official tarball, checksum verified) --------------------------------------------------------
# Needs >= 22.12 (require() of ES modules is on by default from there; some dependencies are ESM-only).
node_ok() { command -v node >/dev/null && node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)'; }
if ! node_ok; then
  step "Installing Node.js $NODE_MAJOR"
  case "$(uname -m)" in x86_64) na=x64;; aarch64) na=arm64;; esac
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || die "cannot reach nodejs.org (install Node.js >= $NODE_MAJOR yourself and re-run)"
  file="$(grep -o "node-v[0-9.]*-linux-$na.tar.xz" "$tmp/SHASUMS256.txt" | head -n1)"
  [[ -n "$file" ]] || die "no Node.js build found for linux-$na"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || die "Node.js checksum mismatch"
  rm -rf "$TOOLS/node"; install -d -m 0755 "$TOOLS/node"
  tar -xJf "$tmp/$file" -C "$TOOLS/node" --strip-components=1 --no-same-owner
  hash -r; ok "node $(node -v) in $TOOLS/node"
fi
NODE_BIN="$(command -v node)"
if [[ "$("$TOOLS/pnpm/node_modules/.bin/pnpm" -v 2>/dev/null || true)" != "$PNPM_VERSION" ]]; then
  install -d -m 0755 "$TOOLS/pnpm"
  npm install --prefix "$TOOLS/pnpm" --no-audit --no-fund "pnpm@$PNPM_VERSION" >/dev/null 2>&1 || die "installing pnpm@$PNPM_VERSION into $TOOLS/pnpm failed"
  hash -r
fi
ok "node $(node -v), pnpm $(pnpm -v)"

# --- Go (only needed to build the daemon) --------------------------------------------------------------------------
go_need="1.26"  # daemon/go.mod: golang.org/x/crypto needs Go 1.26
go_ok() { command -v go >/dev/null && [[ "$(printf '%s\n%s\n' "$go_need" "$(go env GOVERSION | sed 's/^go//')" | sort -V | head -n1)" == "$go_need" ]]; }
if [[ $PREBUILT -eq 0 ]] && ! go_ok; then
  step "Installing Go $go_need+ (private copy in $TOOLS/go)"
  case "$(uname -m)" in x86_64) ga=amd64;; aarch64) ga=arm64;; esac
  meta="$(curl -fsSL 'https://go.dev/dl/?mode=json')" || die "cannot reach go.dev (install Go >= $go_need yourself and re-run)"
  # Newest stable releases first (>= 1.26, this machine's architecture). The canonical download host is dl.google.com; go.dev/dl
  # redirects there. If one file cannot be fetched, the next release is tried instead of stopping.
  recs="$(echo "$meta" | jq -c --arg a "$ga" '[.[] | select(.stable) | .files[] | select(.os=="linux" and .arch==$a and .kind=="archive")] | map(select(.version | capture("^go1\\.(?<m>[0-9]+)") | (.m | tonumber) >= 26)) | .[0:4][]')"
  [[ -n "$recs" ]] || die "no Go >= $go_need archive found on go.dev (install Go yourself and re-run)"
  tmp2="$(mktemp -d)"; got=""
  while IFS= read -r rec; do
    gf="$(echo "$rec" | jq -r .filename)"; gsum="$(echo "$rec" | jq -r .sha256)"
    for url in "https://dl.google.com/go/$gf" "https://go.dev/dl/$gf"; do
      if curl -fsSL "$url" -o "$tmp2/$gf" 2>/dev/null; then
        if echo "$gsum  $tmp2/$gf" | sha256sum -c - >/dev/null 2>&1; then got="$gf"; break 2; fi
        warn "checksum mismatch for $url; trying the next source"
      else
        warn "could not download $url; trying the next source"
      fi
    done
  done <<< "$recs"
  [[ -n "$got" ]] || die "could not download a verified Go archive (install Go >= $go_need yourself, e.g. from https://go.dev/dl/, and re-run)"
  rm -rf "$TOOLS/go"; install -d -m 0755 "$TOOLS"; tar -xzf "$tmp2/$got" -C "$TOOLS"; rm -rf "$tmp2"; hash -r
  go_ok || die "Go >= $go_need is not available after installation"
fi
if [[ $PREBUILT -eq 1 ]]; then ok "prebuilt release bundle: nothing is compiled here (Go is not needed)"; else ok "$(go version)"; fi

# ----------------------------------------------------------------------------------------------------------------
# System user and directories
# ----------------------------------------------------------------------------------------------------------------
step "System user and directories"
id "$USER_NAME" >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$USER_NAME"
getent group docker >/dev/null || groupadd docker
usermod -aG docker "$USER_NAME"
install -d -m 0750 -o root -g "$USER_NAME" "$ETC"
install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DATA"
install -d -m 0755 "$OPT"
touch "$OPT/.enderite-managed" "$ETC/.install-started"
ok "user $USER_NAME, $ETC, $DATA"

# ----------------------------------------------------------------------------------------------------------------
# Database and Redis (secrets are generated once and then preserved)
# ----------------------------------------------------------------------------------------------------------------
API_ENV="$ETC/api.env"

step "PostgreSQL"
DB_PASS=""
if [[ -f "$API_ENV" ]]; then
  DB_PASS="$(envget DATABASE_URL "$API_ENV" | sed -n 's#^postgresql://[^:]*:\([^@]*\)@.*#\1#p')"
fi
[[ -n "$DB_PASS" ]] || DB_PASS="$(rand_hex 24)"
pg -tAc "select 1" >/dev/null 2>&1 || die "PostgreSQL is not running or not reachable as the postgres user"
resolve_db   # the question is asked here when PostgreSQL could not be examined earlier (it was not installed yet)
PG_PORT="$(pg -tAc 'show port' 2>/dev/null || echo 5432)"
if [[ "$(pg -tAc "select 1 from pg_roles where rolname='$DB_USER'")" == 1 ]]; then
  pg -c "ALTER ROLE \"$DB_USER\" WITH LOGIN PASSWORD '$DB_PASS'"
else
  pg -c "CREATE ROLE \"$DB_USER\" WITH LOGIN PASSWORD '$DB_PASS'"
fi
if [[ "$(pg -tAc "select 1 from pg_database where datname='$DB_NAME'")" != 1 ]]; then
  pg -c "CREATE DATABASE \"$DB_NAME\" OWNER \"$DB_USER\""
fi
ok "database $DB_NAME, role $DB_USER (password in $API_ENV)"
DATABASE_URL="postgresql://$DB_USER:$DB_PASS@127.0.0.1:$PG_PORT/$DB_NAME"
# Enderite connects over TCP with a password; some PostgreSQL setups do not allow that for new roles (pg_hba.conf).
if ! PGPASSWORD="$DB_PASS" psql -X -q -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USER" -d "$DB_NAME" -tAc 'select 1' >/dev/null 2>&1; then
  hba="$(pg -tAc 'show hba_file' 2>/dev/null || true)"
  problem "PostgreSQL does not accept password logins for '$DB_USER' from 127.0.0.1 (pg_hba.conf rules: ${hba:-unknown location})." \
    "Enderite's API connects that way. The fix is one added line at the top of that file:" \
    "    host  $DB_NAME  $DB_USER  127.0.0.1/32  scram-sha-256   (then PostgreSQL reloads its configuration; no restart)"
  choose c 1 "Add that line for this role and database only (recommended)" "Stop; I will edit pg_hba.conf myself"
  [[ "$c" == 1 && -n "$hba" && -w "$hba" ]] || die "stopped. Add the line above to ${hba:-pg_hba.conf}, reload PostgreSQL and re-run."
  cp -p "$hba" "$hba.enderite-backup"
  { echo "# Added by the Enderite installer"; echo "host  $DB_NAME  $DB_USER  127.0.0.1/32  scram-sha-256"; cat "$hba.enderite-backup"; } > "$hba"
  pg -tAc 'select pg_reload_conf()' >/dev/null
  sleep 1
  PGPASSWORD="$DB_PASS" psql -X -q -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USER" -d "$DB_NAME" -tAc 'select 1' >/dev/null 2>&1 \
    || { cp -p "$hba.enderite-backup" "$hba"; pg -tAc 'select pg_reload_conf()' >/dev/null; die "still cannot log in; the pg_hba.conf change was reverted (backup: $hba.enderite-backup). Check the password method used by your server."; }
  ok "pg_hba.conf: login rule added (backup: $hba.enderite-backup)"
fi

step "Redis ($REDIS_MODE)"
REDIS_UNIT="$REDIS_SVC"
REDIS_URL=""
redis_pass_from_conf() { awk '/^requirepass[ \t]/{print $2; exit}' "$1" 2>/dev/null || true; }
case "$REDIS_MODE" in
  external) REDIS_URL="$REDIS_URL_OVERRIDE"; ok "using $REDIS_URL_OVERRIDE (not reconfigured)";;
  keep) REDIS_URL="$(envget REDIS_URL "$API_ENV")"; ok "keeping the Redis configured earlier";;
  system)
    conf="$REDIS_CONF"
    rp="$(redis_pass_from_conf "$conf")"
    if [[ -z "$rp" ]]; then
      rp="$(rand_hex 24)"
      cp -p "$conf" "$conf.enderite-backup" 2>/dev/null || true
      printf '\n# Added by the Enderite installer\nrequirepass %s\n' "$rp" >> "$conf"
      sysd restart "$REDIS_SVC"
    fi
    REDIS_URL="redis://:$rp@127.0.0.1:6379/0"; ok "system Redis on loopback with a password";;
  shared)
    rp="$(redis_pass_from_conf "$REDIS_CONF")"
    case "$(redis_reply 6379)" in
      *NOAUTH*|*"Authentication required"*) [[ -n "$rp" ]] || die "the existing Redis on port 6379 requires a password that could not be read from $REDIS_CONF. Re-run with --redis-url redis://:PASSWORD@127.0.0.1:6379/5";;
      "+PONG") rp="";;
      "") die "nothing answers on 127.0.0.1:6379. Start the existing Redis, or choose a private one.";;
    esac
    REDIS_URL="redis://${rp:+:$rp}@127.0.0.1:6379/$REDIS_DB"; REDIS_URL="${REDIS_URL/\/\/@/\/\/}"
    ok "sharing the existing Redis (database $REDIS_DB), its configuration is unchanged";;
  dedicated)
    rbin="$(command -v "$REDIS_BIN" || command -v valkey-server || true)"; [[ -n "$rbin" ]] || die "no redis-server/valkey-server binary found for the private Redis"
    install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DATA/redis"
    rp=""; [[ -f "$ETC/redis.conf" ]] && rp="$(redis_pass_from_conf "$ETC/redis.conf")"
    [[ -n "$rp" ]] || rp="$(rand_hex 24)"
    umask 077
    cat > "$ETC/redis.conf" <<EOF2
# Private Redis for Enderite (written by scripts/install.sh)
bind 127.0.0.1
port $REDIS_PORT
protected-mode yes
requirepass $rp
dir $DATA/redis
daemonize no
save 300 10
appendonly no
EOF2
    umask 022
    chown root:"$USER_NAME" "$ETC/redis.conf"; chmod 0640 "$ETC/redis.conf"
    REDIS_UNIT=enderite-redis; REDIS_BIN_PATH="$rbin"
    REDIS_URL="redis://:$rp@127.0.0.1:$REDIS_PORT/0"
    # Start it now: registering the node and creating the administrator below already talk to Redis.
    if have_systemd && [[ -f "$HERE/../deploy/systemd/enderite-redis.service" ]]; then
      sed -e "s#@REDIS_BIN@#$rbin#g" "$HERE/../deploy/systemd/enderite-redis.service" > /etc/systemd/system/enderite-redis.service
      systemctl daemon-reload; systemctl enable enderite-redis >/dev/null 2>&1 || true
      systemctl restart enderite-redis || warn "could not start the private Redis (journalctl -u enderite-redis -n 50)"
    fi
    ok "private Redis on 127.0.0.1:$REDIS_PORT ($ETC/redis.conf)";;
esac

# ----------------------------------------------------------------------------------------------------------------
# Source and build
# ----------------------------------------------------------------------------------------------------------------
step "Fetching source"
if [[ -z "$SOURCE_DIR" && -f "$HERE/../pnpm-workspace.yaml" && -f "$HERE/../daemon/go.mod" ]]; then SOURCE_DIR="$(cd "$HERE/.." && pwd)"; fi
if [[ -z "$SOURCE_DIR" ]]; then
  git_auth=()
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    git_auth=(-c "http.extraHeader=Authorization: Basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0)")
  fi
  if [[ -d "$SRC_CLONE/.git" ]]; then
    git -C "$SRC_CLONE" "${git_auth[@]}" fetch --depth 1 origin "$REF" 2>&1 | sed 's/^/    /' || die "git fetch failed"
    git -C "$SRC_CLONE" reset --hard FETCH_HEAD >/dev/null
  else
    rm -rf "$SRC_CLONE"
    GIT_TERMINAL_PROMPT=0 git "${git_auth[@]}" clone --depth 1 --branch "$REF" "$REPO_URL" "$SRC_CLONE" 2>&1 | sed 's/^/    /' \
      || die "git clone of $REPO_URL failed. If you installed from a private fork export GITHUB_TOKEN, or copy the repository here and run scripts/install.sh from it."
  fi
  SOURCE_DIR="$SRC_CLONE"
fi
[[ -f "$SOURCE_DIR/pnpm-workspace.yaml" && -f "$SOURCE_DIR/daemon/go.mod" ]] || die "$SOURCE_DIR does not look like an Enderite checkout"
# --checksum: by default rsync skips a file whose size and time match, and two releases can give a changed file both.
if [[ $PREBUILT -eq 1 ]]; then
  rsync -a --checksum --delete --exclude .enderite-managed --exclude node_modules --exclude .next/cache --exclude .git --exclude '.env*' \
    --exclude '*.tsbuildinfo' --exclude daemon/bin "$SOURCE_DIR"/ "$OPT"/
else
  rsync -a --checksum --delete --exclude .enderite-managed --exclude node_modules --exclude .next --exclude dist --exclude .git --exclude '.env*' \
    --exclude '*.tsbuildinfo' --exclude daemon/bin "$SOURCE_DIR"/ "$OPT"/
fi
REVISION="$(git -C "$SOURCE_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
ok "source from $SOURCE_DIR (revision $REVISION) -> $OPT"

if [[ $PREBUILT -eq 1 ]]; then step "Preparing the prebuilt release"; else step "Building (this takes a few minutes)"; fi
export CI=true NEXT_TELEMETRY_DISABLED=1 HOME="${HOME:-/root}"
cd "$OPT"
pnpm install --frozen-lockfile 2>&1 | tail -n 3 | sed 's/^/    /'
find . -name '*.tsbuildinfo' -not -path '*/node_modules/*' -delete
# prisma.config.ts builds its (WASM) schema engine adapter from DATABASE_URL, so it must be set even for `prisma generate`.
if [[ $PREBUILT -eq 1 ]]; then
  # The Prisma client is generated per machine; everything else was compiled when the release was made.
  (cd apps/api && DATABASE_URL="$DATABASE_URL" pnpm exec prisma generate 2>&1 | tail -n 3 | sed 's/^/    /')
  # The panel's /api proxy target was compiled in as a placeholder: point it at this installation's API.
  for f in apps/panel/.next/routes-manifest.json apps/panel/.next/required-server-files.json apps/panel/.next/required-server-files.js; do
    [[ -f "$f" ]] && sed -i "s#http://enderite-api.placeholder.invalid#http://127.0.0.1:$API_PORT#g" "$f"
  done
  ! grep -rq "enderite-api.placeholder.invalid" apps/panel/.next --include=*.json --include=*.js -l 2>/dev/null || die "the prebuilt panel still contains the API placeholder; try --build-from-source"
  mkdir -p dist; cp "dist/enderite-daemon-linux-$PB_ARCH" dist/enderite-daemon; chmod 0755 dist/enderite-daemon
  [[ -f apps/api/dist/main.js && -f apps/panel/.next/BUILD_ID ]] || die "the release bundle is incomplete"
  APP_VERSION="$(jq -r .version apps/api/package.json 2>/dev/null || echo 0.0.0)"
  ok "prebuilt API, panel and daemon $APP_VERSION ready ($PB_ARCH)"
else
  DATABASE_URL="$DATABASE_URL" API_URL="http://127.0.0.1:$API_PORT" pnpm -r build 2>&1 | grep -Ev '^\s*$' | tail -n 15 | sed 's/^/    /'
  [[ -f apps/api/dist/main.js && -f apps/panel/.next/BUILD_ID ]] || die "build output is missing; see the messages above"
  mkdir -p dist
  APP_VERSION="$(jq -r .version apps/api/package.json 2>/dev/null || echo 0.0.0)"
  (cd daemon && go build -trimpath -ldflags "-s -w -X main.version=$APP_VERSION" -o "$OPT/dist/enderite-daemon" ./cmd/enderite-daemon)
  ok "API, panel and daemon built"
fi
chmod -R go+rX "$OPT"
install -d -o "$USER_NAME" -g "$USER_NAME" -m 0755 "$OPT/apps/panel/.next/cache"

# ----------------------------------------------------------------------------------------------------------------
# Configuration
# ----------------------------------------------------------------------------------------------------------------
step "Writing configuration"
MASTER_KEY="$(envget ENDERITE_MASTER_KEY "$API_ENV")"
[[ -n "$MASTER_KEY" ]] || MASTER_KEY="$(openssl rand -base64 32)"
umask 077
UPDATE_TOKEN="$(envget ENDERITE_UPDATE_TOKEN "$API_ENV")"
DB_BACKUP_DIR="$(envget ENDERITE_DB_BACKUP_DIR "$API_ENV")"
[[ -n "$DB_BACKUP_DIR" ]] || DB_BACKUP_DIR="$DATA/db-backups"
install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DB_BACKUP_DIR"
cat > "$API_ENV.new" <<EOF
NODE_ENV=production
DATABASE_URL=$DATABASE_URL
REDIS_URL=$REDIS_URL
ENDERITE_MASTER_KEY=$MASTER_KEY
PANEL_ORIGIN=$ORIGIN
API_HOST=127.0.0.1
API_PORT=$API_PORT
COOKIE_SECURE=$COOKIE_SECURE
ENDERITE_DB_BACKUP_DIR=$DB_BACKUP_DIR
$([[ -z "$UPDATE_URL" ]] || echo "ENDERITE_UPDATE_URL=$UPDATE_URL")
$([[ -z "$UPDATE_TOKEN" ]] || echo "ENDERITE_UPDATE_TOKEN=$UPDATE_TOKEN")
EOF
mv "$API_ENV.new" "$API_ENV"
cat > "$ETC/panel.env" <<EOF
NODE_ENV=production
NEXT_TELEMETRY_DISABLED=1
API_URL=http://127.0.0.1:$API_PORT
EOF
chown root:"$USER_NAME" "$API_ENV" "$ETC/panel.env"; chmod 0640 "$API_ENV" "$ETC/panel.env"
umask 022
cat > "$CONF" <<EOF
# Remembered by scripts/install.sh so that a re-run keeps the same setup.
HOST=$HOST
DOMAIN=$DOMAIN
EMAIL=$EMAIL
TLS_MODE=$TLS_MODE
PUBLIC_URL=$PUBLIC_URL
NO_NGINX=$NO_NGINX
ADMIN_USER=$ADMIN_USER
DB_NAME=$DB_NAME
DB_USER=$DB_USER
API_PORT=$API_PORT
PANEL_PORT=$PANEL_PORT
DIRECT_TLS=$DIRECT_TLS
PANEL_INNER_PORT=$PANEL_INNER_PORT
HARD_QUOTA=$HARD_QUOTA
DAEMON_PORT=$DAEMON_PORT
HTTP_PORT=$HTTP_PORT
HTTPS_PORT=$HTTPS_PORT
UPDATE_URL=$UPDATE_URL
NGX_STRATEGY=$NGX_STRATEGY
REDIS_MODE=$REDIS_MODE
REDIS_PORT=$REDIS_PORT
REDIS_DB=$REDIS_DB
DISABLED_DEFAULT_SITE=$DISABLED_DEFAULT_SITE
REVISION=$REVISION
EOF
chmod 0644 "$CONF"
ok "$API_ENV (secrets preserved on re-runs: master key, database and Redis passwords)"

step "Database migrations"
as_app "$NODE_BIN" dist/cli.js migrate 2>&1 | tail -n 2 | sed 's/^/    /'

# --- Local node + daemon config ---------------------------------------------------------------------------------
step "Registering this machine as a node"
DAEMON_JSON="$ETC/daemon.json"
if [[ ! -f "$ETC/daemon.crt" ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1825 -subj "/CN=enderite-daemon" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout "$ETC/daemon.key" -out "$ETC/daemon.crt" 2>/dev/null
  chown root:"$USER_NAME" "$ETC/daemon.key" "$ETC/daemon.crt"; chmod 0640 "$ETC/daemon.key"; chmod 0644 "$ETC/daemon.crt"
fi
FP="$(openssl x509 -in "$ETC/daemon.crt" -outform DER | sha256sum | cut -d' ' -f1)"
existing_local="$(as_app "$NODE_BIN" dist/cli.js list-nodes | jq -r '[.[] | select(.isLocal)] | length')"
if [[ "$existing_local" == 0 || ! -f "$DAEMON_JSON" ]]; then
  [[ "$existing_local" == 0 ]] || die "a local node exists in the database but $DAEMON_JSON is missing. Rotate its secret in the panel (Nodes) and write the daemon config by hand, or remove the node first."
  reg="$(as_app "$NODE_BIN" dist/cli.js register-node --name local --fqdn 127.0.0.1 --port "$DAEMON_PORT" --scheme https --local --fingerprint "$FP" | tail -n1)"
  nid="$(echo "$reg" | jq -r .nodeId)"; nsec="$(echo "$reg" | jq -r .secret)"
  [[ -n "$nid" && "$nid" != null && ${#nsec} -ge 32 ]] || die "node registration returned unexpected output"
  umask 077
  jq -n --arg id "$nid" --arg s "$nsec" --arg listen "127.0.0.1:$DAEMON_PORT" --arg data "$DATA" \
    '{nodeId:$id, secret:$s, listen:$listen, tls:true, certFile:"/etc/enderite/daemon.crt", keyFile:"/etc/enderite/daemon.key", dataRoot:$data, dockerSocket:"/var/run/docker.sock"}' > "$DAEMON_JSON"
  umask 022
  chown root:"$USER_NAME" "$DAEMON_JSON"; chmod 0640 "$DAEMON_JSON"
  ok "node $nid registered, certificate pinned (sha256 ${FP:0:16}…)"
else
  ok "local node already registered; $DAEMON_JSON kept"
fi

# --- First administrator ---------------------------------------------------------------------------------------
step "Administrator account"
GENERATED_PW=""
admins="$(pg -d "$DB_NAME" -tAc 'select count(*) from "Admin"')"
if [[ "$admins" == 0 ]]; then
  if [[ -z "$ADMIN_PASSWORD" ]]; then ADMIN_PASSWORD="$(rand_hex 12)"; GENERATED_PW=1; fi
  (( ${#ADMIN_PASSWORD} >= 12 )) || die "the administrator password must be at least 12 characters"
  ( export ENDERITE_ADMIN_USER="$ADMIN_USER" ENDERITE_ADMIN_PASSWORD="$ADMIN_PASSWORD"; as_app "$NODE_BIN" dist/cli.js create-admin | tail -n1 | sed 's/^/    /' )
  CREATED_ADMIN=1
  # Saved right away: if a later step fails, the re-run finds the administrator already there and could not show the password again.
  ( umask 077; { echo "Enderite first administrator (delete this file after saving the password)"; echo "user: $ADMIN_USER"; echo "password: $ADMIN_PASSWORD"; } > /root/enderite-admin.txt )
else
  CREATED_ADMIN=0; ok "an administrator already exists; not changed"
fi

# ----------------------------------------------------------------------------------------------------------------
# systemd
# ----------------------------------------------------------------------------------------------------------------
step "Installing services"
install -m 0755 "$OPT/dist/enderite-daemon" /usr/local/bin/enderite-daemon.new && mv -f /usr/local/bin/enderite-daemon.new /usr/local/bin/enderite-daemon
# What is installed now must be the version that was asked for, otherwise this is not a successful install.
WANT_VERSION="$(jq -r .version "$SOURCE_DIR/apps/api/package.json")"
HAVE_VERSION="$(jq -r .version "$OPT/apps/api/package.json")"
DAEMON_VERSION="$(/usr/local/bin/enderite-daemon -version 2>/dev/null || echo unknown)"
[[ "$HAVE_VERSION" == "$WANT_VERSION" && "$DAEMON_VERSION" == "$WANT_VERSION" ]] \
  || die "version $WANT_VERSION was to be installed, but the panel is at $HAVE_VERSION and the daemon at $DAEMON_VERSION"
for u in enderite-daemon enderite-api enderite-panel; do
  sed -e "s#@NODE@#$NODE_BIN#g" -e "s#redis-server.service#$REDIS_UNIT.service#g" -e "s#next start -p 3000 -H 127.0.0.1#next start -p ${PANEL_INNER_PORT:-$PANEL_PORT} -H $PANEL_BIND#" \
    "$OPT/deploy/systemd/$u.service" > "/etc/systemd/system/$u.service"
done
if [[ "$HARD_QUOTA" == 1 ]]; then
  qu="$(id -u "$USER_NAME")"; qg="$(id -g "$USER_NAME")"
  sed -e "s#@DATA@#$DATA#g" -e "s#@OWNER@#$qu:$qg#g" -e "s#@UID@#$qu#g" -e "s#@GID@#$qg#g" "$OPT/deploy/systemd/enderite-quota.service" > /etc/systemd/system/enderite-quota.service
  qtmp="$(mktemp)"; jq '.quota="loop"' "$DAEMON_JSON" > "$qtmp" && cat "$qtmp" > "$DAEMON_JSON"; rm -f "$qtmp"
  ok "hard disk limits enabled (service enderite-quota)"
else
  qtmp="$(mktemp)"; jq 'del(.quota)' "$DAEMON_JSON" > "$qtmp" && cat "$qtmp" > "$DAEMON_JSON"; rm -f "$qtmp"
fi
if [[ $DIRECT_TLS -eq 1 ]]; then
  install -d -m 0750 -o root -g "$USER_NAME" "$ETC/tls"
  if [[ -n "$TLS_CERT_FILE" ]]; then
    [[ "$(openssl x509 -in "$TLS_CERT_FILE" -noout -pubkey 2>/dev/null | openssl pkey -pubin -outform der 2>/dev/null | sha256sum)" == "$(openssl pkey -in "$TLS_KEY_FILE" -pubout -outform der 2>/dev/null | sha256sum)" ]] \
      || die "the certificate and the private key do not belong together (or are not valid PEM files)"
    install -m 0644 -o root -g "$USER_NAME" "$TLS_CERT_FILE" "$ETC/tls/panel.crt"; install -m 0640 -o root -g "$USER_NAME" "$TLS_KEY_FILE" "$ETC/tls/panel.key"
    echo custom > "$ETC/tls/source"; ok "your certificate was installed in $ETC/tls"
  elif [[ ! -f "$ETC/tls/panel.crt" || "$(cat "$ETC/tls/host" 2>/dev/null)" != "$HOST" || "$(cat "$ETC/tls/source" 2>/dev/null)" != selfsigned ]]; then
    if [[ "$HOST" =~ ^[0-9.]+$ ]]; then san="IP:$HOST"; else san="DNS:$HOST"; fi
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 825 -subj "/CN=$HOST" -addext "subjectAltName=$san" \
      -keyout "$ETC/tls/panel.key" -out "$ETC/tls/panel.crt" 2>/dev/null
    chown root:"$USER_NAME" "$ETC/tls/panel.key" "$ETC/tls/panel.crt"; chmod 0640 "$ETC/tls/panel.key"; chmod 0644 "$ETC/tls/panel.crt"
    echo "$HOST" > "$ETC/tls/host"; echo selfsigned > "$ETC/tls/source"
    ok "self-signed certificate for $HOST created (valid 825 days)"
  fi
  cat > "$ETC/tls.env" <<EOF
TLS_CERT=$ETC/tls/panel.crt
TLS_KEY=$ETC/tls/panel.key
LISTEN_HOST=0.0.0.0
LISTEN_PORT=$PANEL_PORT
TARGET_PORT=$PANEL_INNER_PORT
EOF
elif [[ $FRONT -eq 1 ]]; then
  cat > "$ETC/tls.env" <<EOF
PLAIN_HTTP=1
LISTEN_HOST=0.0.0.0
LISTEN_PORT=$PANEL_PORT
TARGET_PORT=$PANEL_INNER_PORT
EOF
fi
if [[ $FRONT -eq 1 ]]; then
  chown root:"$USER_NAME" "$ETC/tls.env"; chmod 0640 "$ETC/tls.env"
  sed -e "s#@NODE@#$NODE_BIN#g" "$OPT/deploy/systemd/enderite-tls.service" > /etc/systemd/system/enderite-tls.service
fi
if [[ "$REDIS_MODE" == dedicated ]]; then sed -e "s#@REDIS_BIN@#$REDIS_BIN_PATH#g" "$OPT/deploy/systemd/enderite-redis.service" > /etc/systemd/system/enderite-redis.service; fi
# the updater: root-owned script + path unit. The API can only drop a request file; the script re-verifies everything.
install -d -m 0755 /usr/local/lib/enderite "$ETC/release-keys"
install -m 0755 "$OPT/scripts/apply-update.sh" /usr/local/lib/enderite/apply-update.sh
for k in "$OPT"/deploy/release-keys/*.pub; do [[ -e "$k" ]] && install -m 0644 "$k" "$ETC/release-keys/"; done
install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DATA/updates"
cp "$OPT/deploy/systemd/enderite-updater.service" "$OPT/deploy/systemd/enderite-updater.path" /etc/systemd/system/
ok "units written to /etc/systemd/system$(compgen -G "$ETC/release-keys/*.pub" >/dev/null && echo "; release keys installed" || echo "; no release key yet: in-panel updates stay disabled until one is added to $ETC/release-keys")"

# ----------------------------------------------------------------------------------------------------------------
# nginx / TLS
# ----------------------------------------------------------------------------------------------------------------
nginx_locations() {
  cat <<EOF
    client_max_body_size 1100m;
    server_tokens off;

    # API, console WebSocket, uploads and downloads go straight to the API (no buffering of large bodies).
    location /api/ {
        proxy_pass http://127.0.0.1:$API_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        # HSTS is set (or not) once, by this site: drop the API's own copy so browsers never get two
        proxy_hide_header Strict-Transport-Security;
        proxy_set_header Connection \$enderite_connection_upgrade;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        # lists and logs are text that shrinks to a tenth: compress them on the way out (downloads stay as they are)
        gzip on;
        gzip_proxied any;
        gzip_vary on;
        gzip_comp_level 5;
        gzip_min_length 1024;
        gzip_types application/json text/plain text/csv;
    }

    location / {
        proxy_pass http://127.0.0.1:$PANEL_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
EOF
}
nginx_has_http2_directive() {
  local v; v="$(nginx -v 2>&1 | sed -n 's|.*nginx/\([0-9.]*\).*|\1|p')"
  [[ -n "$v" && "$(printf '1.25.1\n%s\n' "$v" | sort -V | head -n1)" == 1.25.1 ]]
}
# IPv6 listeners only where the kernel has IPv6; nginx refuses to start otherwise.
v6() { if [[ -s /proc/net/if_inet6 ]]; then printf '    listen [::]:%s%s;\n' "$1" "${2:+ $2}"; fi; }
nginx_conf() { # mode: http | tls ; cert ; key ; server_name ; hsts
  local mode="$1" cert="${2:-}" key="${3:-}" sn="${4:-_}" hsts="${5:-0}" ds="" l80="$HTTP_PORT" l443="$HTTPS_PORT" redir
  [[ "$NGX_STRATEGY" != fresh ]] || ds=" default_server"   # only when Enderite is the only site on this nginx
  redir='https://$host'; [[ "$HTTPS_PORT" == 443 ]] || redir="$redir:$HTTPS_PORT"
  echo "# Managed by scripts/install.sh — changes are overwritten on the next run."
  echo 'map $http_upgrade $enderite_connection_upgrade { default upgrade; "" close; }'
  printf 'server {\n    listen %s%s;\n%s    server_name %s;\n' "$l80" "$ds" "$(v6 "$l80" "${ds# }")" "$sn"
  if [[ "$mode" == http ]]; then
    nginx_locations
  else
    echo '    location /.well-known/acme-challenge/ { root /var/www/html; }'
    printf '    location / { return 301 %s$request_uri; }\n' "$redir"
  fi
  echo '}'
  if [[ "$mode" != http ]]; then
    printf 'server {\n    listen %s ssl%s;\n%s    server_name %s;\n' "$l443" "$ds" "$(v6 "$l443" "ssl${ds}")" "$sn"
    printf '    ssl_certificate %s;\n    ssl_certificate_key %s;\n' "$cert" "$key"
    echo '    ssl_protocols TLSv1.2 TLSv1.3;'
    echo '    ssl_session_cache shared:enderite:10m;'
    # HTTP/2 loads a page's many files over one connection (the directive exists from nginx 1.25.1 on)
    if nginx_has_http2_directive; then echo '    http2 on;'; fi
    [[ "$hsts" == 1 ]] && echo '    add_header Strict-Transport-Security "max-age=31536000" always;'
    nginx_locations
    echo '}'
  fi
}

# Every nginx change is tested before it is reloaded; if nginx rejects it, Enderite's file is taken out again so the
# existing sites keep working exactly as before.
NGX_BACKUP=""; DEFAULT_DISABLED_NOW=0
nginx_prepare() { if [[ -f "$NGX_FILE" ]]; then NGX_BACKUP="$(mktemp)"; cp -p "$NGX_FILE" "$NGX_BACKUP"; fi; }
nginx_rollback() {
  if [[ -n "$NGX_BACKUP" ]]; then cp -p "$NGX_BACKUP" "$NGX_FILE"; else rm -f "$NGX_FILE" /etc/nginx/sites-enabled/enderite; fi
  if [[ $DEFAULT_DISABLED_NOW -eq 1 ]]; then ln -sf ../sites-available/default /etc/nginx/sites-enabled/default; fi
}
reload_nginx() {
  local out
  if ! out="$(nginx -t 2>&1)"; then
    nginx_rollback
    echo "$out" | sed 's/^/    /' >&2
    if nginx -t >/dev/null 2>&1; then die "nginx rejected Enderite's site (messages above). It was removed again; nginx is exactly as it was before."
    else die "nginx's own configuration is invalid even without Enderite's site, so that problem was already there (messages above). Enderite left nginx as it found it."; fi
  fi
  if have_systemd; then systemctl enable nginx >/dev/null 2>&1; systemctl reload nginx 2>/dev/null || systemctl restart nginx
  elif pgrep -x nginx >/dev/null; then nginx -s reload; fi
}

if [[ $DIRECT -eq 1 ]]; then
  step "No nginx (direct mode)"; ok "panel answers on 0.0.0.0:$PANEL_PORT through the front (enderite-tls); the panel itself listens on 127.0.0.1:$PANEL_INNER_PORT"
elif [[ "$NGX_STRATEGY" == none ]]; then
  step "nginx (not touched)"
  install -d -m 0755 "$ETC"
  { echo "# Example nginx site for Enderite behind your own proxy. Adjust listen/ssl lines, then include it in your nginx."
    NGX_STRATEGY=add; nginx_conf http "" "" "${HOST:-_}"; NGX_STRATEGY=none; } > "$ETC/nginx-enderite.conf.example"
  ok "example written to $ETC/nginx-enderite.conf.example (panel 127.0.0.1:$PANEL_PORT, API 127.0.0.1:$API_PORT)"
elif [[ $NO_NGINX -eq 0 ]]; then
  step "nginx ($NGX_STRATEGY, $TLS_MODE)"
  mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/conf.d /var/www/html
  nginx_prepare
  if [[ $DISABLED_DEFAULT_SITE -eq 1 && -L /etc/nginx/sites-enabled/default ]]; then rm -f /etc/nginx/sites-enabled/default; DEFAULT_DISABLED_NOW=1; fi
  ln -sf "$NGX_FILE" /etc/nginx/sites-enabled/enderite
  sn=_; [[ "$NGX_STRATEGY" == fresh ]] || sn="$HOST"
  case "$TLS_MODE" in
    http)
      nginx_conf http "" "" "$sn" > "$NGX_FILE"
      warn "the panel is served over plain HTTP. Passwords and session cookies are not encrypted: use this for testing only (see --self-signed / --domain)."
      ;;
    selfsigned)
      install -d -m 0755 /etc/nginx/enderite-tls
      if [[ ! -f /etc/nginx/enderite-tls/panel.crt || "$(cat /etc/nginx/enderite-tls/host 2>/dev/null)" != "$HOST" ]]; then
        if [[ "$HOST" =~ ^[0-9.]+$ ]]; then san="IP:$HOST"; else san="DNS:$HOST"; fi
        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 825 -subj "/CN=$HOST" \
          -addext "subjectAltName=$san" -keyout /etc/nginx/enderite-tls/panel.key -out /etc/nginx/enderite-tls/panel.crt 2>/dev/null
        chmod 0600 /etc/nginx/enderite-tls/panel.key; echo "$HOST" > /etc/nginx/enderite-tls/host
      fi
      nginx_conf tls /etc/nginx/enderite-tls/panel.crt /etc/nginx/enderite-tls/panel.key "$sn" 0 > "$NGX_FILE"
      ;;
    letsencrypt)
      live="/etc/letsencrypt/live/$DOMAIN"
      if [[ ! -f "$live/fullchain.pem" ]]; then
        nginx_conf http "" "" "$DOMAIN" > "$NGX_FILE"
        reload_nginx
        have_systemd || warn "--no-systemd: skipping the Let's Encrypt request"
        if have_systemd; then
          certbot certonly --nginx -d "$DOMAIN" -m "$EMAIL" --agree-tos --no-eff-email -n \
            --deploy-hook "systemctl reload nginx" 2>&1 | sed 's/^/    /' \
            || { nginx_rollback; reload_nginx; die "Let's Encrypt failed (Enderite's site was removed again). Check that $DOMAIN points to this server and ports 80/443 are reachable, then re-run."; }
        fi
      fi
      nginx_conf tls "$live/fullchain.pem" "$live/privkey.pem" "$DOMAIN" 1 > "$NGX_FILE"
      ;;
  esac
  reload_nginx
  [[ -z "$NGX_BACKUP" ]] || rm -f "$NGX_BACKUP"
fi
if [[ $UFW_OPEN -eq 1 ]]; then
  for up in $UFW_PORTS; do
    if [[ "$FW_KIND" == ufw ]]; then ufw allow "$up/tcp" >/dev/null; else firewall-cmd --permanent --add-port="$up/tcp" >/dev/null; fi
  done
  [[ "$FW_KIND" != firewalld ]] || firewall-cmd --reload >/dev/null
  ok "$FW_KIND: opened ${UFW_PORTS// /, } (Minecraft ports are NOT opened; see the notes below)"
fi

# ----------------------------------------------------------------------------------------------------------------
# Start and verify
# ----------------------------------------------------------------------------------------------------------------
RESULT=0
if have_systemd; then
  step "Starting services"
  systemctl daemon-reload
  [[ "$REDIS_MODE" != dedicated ]] || { systemctl enable enderite-redis >/dev/null 2>&1; systemctl restart enderite-redis; }
  systemctl enable enderite-daemon enderite-api enderite-panel enderite-updater.path >/dev/null 2>&1
  systemctl start enderite-updater.path >/dev/null 2>&1 || true
  if [[ "$HARD_QUOTA" == 1 ]]; then systemctl enable enderite-quota >/dev/null 2>&1; systemctl restart enderite-quota
  else systemctl disable --now enderite-quota >/dev/null 2>&1 || true; rm -f /etc/systemd/system/enderite-quota.service; fi
  systemctl restart enderite-daemon enderite-api enderite-panel
  if [[ $FRONT -eq 1 ]]; then systemctl enable enderite-tls >/dev/null 2>&1; systemctl restart enderite-tls; else systemctl disable --now enderite-tls >/dev/null 2>&1 || true; rm -f /etc/systemd/system/enderite-tls.service; fi
  do_verify || RESULT=1
else
  step "Skipping service start (--no-systemd)"
fi

# ----------------------------------------------------------------------------------------------------------------
# Summary
# ----------------------------------------------------------------------------------------------------------------
echo
echo "${B}Enderite $REVISION is installed.${Z}"
echo "  Panel:      ${B}$ORIGIN${Z}"
if [[ "${CREATED_ADMIN:-0}" == 1 ]]; then
  echo "  Login:      ${B}$ADMIN_USER${Z} / ${B}$ADMIN_PASSWORD${Z}$([[ -n "$GENERATED_PW" ]] && echo '   <- generated, shown only now; change it under Settings')"
  echo "              (also saved to /root/enderite-admin.txt, root only)"
elif [[ -f /root/enderite-admin.txt ]]; then
  echo "  Login:      the first administrator's password is in ${B}/root/enderite-admin.txt${Z} (root only; delete it once saved)"
fi
cat <<EOF
  Services:   systemctl status enderite-api enderite-panel enderite-daemon
  Logs:       journalctl -u enderite-api -u enderite-panel -u enderite-daemon -f
  Config:     $ETC   Data: $DATA   Code: $OPT
  Update:     sudo ./scripts/update.sh   (backs up the database first; secrets, database and servers are kept)
  Re-check:   sudo $0 --verify
  Uninstall:  sudo ./scripts/uninstall.sh   (add --purge --yes to also delete data)

Notes
  - Minecraft servers get a host port from the node's range 25565-25665. New servers are published on 127.0.0.1 only; choose a
    wider exposure scope in the wizard to let players in, and open that port in your firewall / cloud security group.
    Docker publishes ports itself and bypasses ufw rules, so check what you expose.
  - The first server install pulls a Java image from Docker Hub and downloads server software from Mojang/PaperMC/Spigot, so the
    machine needs outbound internet access.
EOF
[[ "$TLS_MODE" != selfsigned ]] || echo "  - Self-signed certificate: your browser will show a warning for $HOST; that is expected."
[[ $DIRECT -eq 0 || $DIRECT_TLS -eq 1 ]] || echo "  - ${Y}Plain HTTP${Z} on port $PANEL_PORT (no nginx): passwords travel unencrypted. Fine on a home network; re-run with --https for built-in HTTPS, or --domain for Let's Encrypt."
[[ $DIRECT_TLS -eq 0 || "$(cat "$ETC/tls/source" 2>/dev/null)" != selfsigned ]] || echo "  - Self-signed certificate on port $PANEL_PORT: your browser will show a warning for $HOST; that is expected. Use --tls-cert/--tls-key for a real one."
[[ "$TLS_MODE" != http || $NO_NGINX -eq 1 ]] || echo "  - ${Y}HTTP only:${Z} rerun with --self-signed or --domain before using real passwords."
exit $RESULT

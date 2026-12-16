#!/usr/bin/env bash
# Let's Encrypt pre-flight: catches the usual reasons a certificate request fails BEFORE the installer touches anything.
#   scripts/le-preflight.sh DOMAIN EMAIL
# Exit codes: 0 all good, 1 a problem that will make the request fail, 2 warnings only (it may still work).
# Test hooks (never needed in normal use): LE_DNS_ANSWER="1.2.3.4 ..." LE_LOCAL_IPS="..." LE_PUBLIC_IP=... LE_SKIP_NET=1 LE_LISTENERS="80:nginx 443:"
set -u
DOMAIN="${1:-}"; EMAIL="${2:-}"
bad=0; warned=0
ok()   { echo "    ok   $*"; }
warn() { echo "    warn $*"; warned=1; }
fail() { echo "    FAIL $*"; bad=1; }

[[ -n "$DOMAIN" && -n "$EMAIL" ]] || { echo "usage: $0 DOMAIN EMAIL" >&2; exit 1; }

# --- the names themselves ---
if [[ "$DOMAIN" =~ ^[0-9.]+$ || "$DOMAIN" == *:* ]]; then fail "Let's Encrypt does not issue certificates for IP addresses ($DOMAIN). Use a domain name, or --self-signed."
elif [[ ! "$DOMAIN" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]; then fail "'$DOMAIN' is not a valid public domain name."
elif [[ "$DOMAIN" =~ \.(local|localhost|internal|lan|home|corp|test|invalid|example)$ ]]; then fail "'$DOMAIN' ends in a private/reserved suffix; Let's Encrypt cannot validate it."
elif [[ "$DOMAIN" == \** ]]; then fail "wildcard names need DNS validation, which this installer does not do. Use a normal host name."
else ok "domain name looks valid: $DOMAIN"; fi
email_re='^[^[:space:]@,;]+@[^[:space:]@,;]+\.[^[:space:]@,;]+$'
reserved_re='@(example\.(com|org|net)|localhost)$'
if [[ "$EMAIL" =~ $email_re && ! "$EMAIL" =~ $reserved_re ]]; then ok "contact address: $EMAIL"
else fail "'$EMAIL' is not a usable contact address (Let's Encrypt rejects example.com and similar)."; fi

# --- DNS: the name must lead to THIS machine ---
if [[ -n "${LE_DNS_ANSWER+x}" ]]; then answer="$LE_DNS_ANSWER"; else answer="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"; fi
if [[ -z "${LE_LOCAL_IPS+x}" ]]; then LE_LOCAL_IPS="$(ip -o -4 addr show scope global 2>/dev/null | awk '{sub(/\/.*/,"",$4); print $4}' | tr '\n' ' ')"; fi
pub="${LE_PUBLIC_IP:-}"
if [[ -z "$pub" && -z "${LE_SKIP_NET:-}" ]]; then pub="$(curl -fsS -m 6 https://api.ipify.org 2>/dev/null || true)"; fi
if [[ -z "${answer// /}" ]]; then
  fail "$DOMAIN does not resolve in DNS. Create an A record pointing to this server, wait for it to propagate, then re-run."
else
  match=""
  for a in $answer; do for l in $LE_LOCAL_IPS $pub; do [[ -n "$l" && "$a" == "$l" ]] && match="$a"; done; done
  if [[ -n "$match" ]]; then ok "$DOMAIN -> $match, which is this server"
  elif [[ -n "$pub" ]]; then fail "$DOMAIN points to ${answer% } but this server's public address is $pub. Fix the DNS record (or run this on the right machine)."
  else warn "$DOMAIN points to ${answer% }, which is not an address on this machine, and the public address could not be looked up. Fine behind NAT with port forwarding; otherwise the request will fail."; fi
fi

# --- ports 80 (HTTP-01 challenge) and 443 must be reachable by us ---
listener() { # prints the program listening on TCP port $1 (empty when free)
  if [[ -n "${LE_LISTENERS+x}" ]]; then for e in $LE_LISTENERS; do [[ "${e%%:*}" == "$1" ]] && echo "${e#*:}"; done; return; fi
  ss -H -ltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n1
}
for p in 80 443; do
  who="$(listener "$p")"
  if [[ -z "$who" ]]; then ok "port $p is free"
  elif [[ "$who" == nginx ]]; then ok "port $p is served by nginx (the installer adds a site next to what is there)"
  else warn "port $p is used by '$who'. nginx cannot serve Enderite there; stop it, or use --nginx-add/--http-port with a reverse proxy you control."; fi
done
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  ufw status 2>/dev/null | grep -Eq '(^|[^0-9])80(/tcp)?[[:space:]]+ALLOW|Nginx (Full|HTTP)' || warn "ufw is active and port 80 does not look allowed; the installer offers to open it, but a cloud firewall/security group must be opened by you."
fi

# --- can we reach Let's Encrypt at all? ---
if [[ -z "${LE_SKIP_NET:-}" ]]; then
  if curl -fsS -m 10 -o /dev/null https://acme-v02.api.letsencrypt.org/directory 2>/dev/null; then ok "Let's Encrypt (acme-v02.api.letsencrypt.org) is reachable"
  else fail "cannot reach acme-v02.api.letsencrypt.org over HTTPS from this machine (outbound firewall or proxy?)."; fi
fi

echo "    note: Let's Encrypt allows 5 failed validations per hour per name and 50 certificates per week per registered domain. Repeated failed runs can lock you out for an hour."
if (( bad )); then exit 1; fi
if (( warned )); then exit 2; fi
exit 0

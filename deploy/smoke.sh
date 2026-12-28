#!/usr/bin/env bash
# ok() always succeeds, so "test && ok || bad" is a safe if-then-else here.
# shellcheck disable=SC2015
# After every deploy and rollback: are the three public parts up and answering as they should?
# (D-097). Also what the uptime monitors check, in more detail. Reads no secrets.
#
#   deploy/smoke.sh https://afterglow.film https://api.afterglow.film https://media.afterglow.film
set -euo pipefail

WEB=${1:?usage: smoke.sh <web url> <api url> <media url>}
API=${2:?api url}
MEDIA=${3:?media url}
TRIES=${SMOKE_TRIES:-10}
fail=0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# get <name> <url>: status code into $tmp/<name>.code, headers and body beside it, with retries
# while a new deploy reaches every edge location.
get() {
  local code
  for _ in $(seq "$TRIES"); do
    code=$(curl -sS -o "$tmp/$1.body" -D "$tmp/$1.headers" -w '%{http_code}' --max-time 15 "$2" || echo 000)
    [[ "$code" =~ ^(2|3|4) ]] && [ "$code" != 429 ] && break
    sleep 3
  done
  echo "$code" >"$tmp/$1.code"
}
ok() { printf '  ✓ %s\n' "$*"; }
bad() {
  printf '  ✗ %s\n' "$*"
  fail=1
}
header() { grep -i "^$2:" "$tmp/$1.headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' || true; }

echo "web: $WEB"
get web "$WEB/"
[ "$(cat "$tmp/web.code")" = 200 ] && ok "home page 200" || bad "home page answered $(cat "$tmp/web.code")"
csp=$(header web content-security-policy)
[[ "$csp" == *"frame-src 'none'"* ]] && ok "CSP with frame-src 'none'" || bad "no strict CSP on the home page"
[[ "$csp" == *"'nonce-"* && "$csp" != *"script-src 'self' 'unsafe-inline'"* ]] && ok "scripts by nonce only" || bad "script-src is not nonce-based"
[ -n "$(header web strict-transport-security)" ] && ok "HSTS" || bad "no Strict-Transport-Security"
if grep -q "No mock is registered for" "$tmp/web.body"; then bad "the page carries mock API code"; else ok "no mock API in the page"; fi

echo "api: $API"
get ready "$API/api/v1/health/ready"
code=$(cat "$tmp/ready.code")
if [ "$code" = 200 ]; then
  python3 - "$tmp/ready.body" <<'PY' || fail=1
import json, sys
checks = json.load(open(sys.argv[1]))["checks"]
for name in ("database", "redis"):
    print(f"  {'✓' if checks.get(name) == 'ok' else '✗'} {name}: {checks.get(name)}")
worker = checks.get("worker")
# The worker is reported, not required: reads keep working while it restarts.
print(f"  {'✓' if worker == 'ok' else '!'} worker heartbeat: {worker}")
sys.exit(0 if all(checks.get(n) == "ok" for n in ("database", "redis")) else 1)
PY
else
  bad "health/ready answered $code"
fi
[ -n "$(header ready strict-transport-security)" ] && ok "HSTS" || bad "no Strict-Transport-Security on the API"

echo "media edge: $MEDIA"
# A made-up token must be refused: proves the Worker is deployed, has its keys, and checks.
get media "$MEDIA/m/not-a-token/titles/smoke/smoke/master.m3u8"
code=$(cat "$tmp/media.code")
[ "$code" = 403 ] && ok "an invalid token is refused (403)" || bad "an invalid token got $code, expected 403"

if [ "$fail" = 0 ]; then echo "✓ smoke test passed"; else echo "✗ smoke test failed"; fi
exit "$fail"

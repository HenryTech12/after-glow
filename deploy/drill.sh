#!/usr/bin/env bash
# A release and rollback drill on this machine (D-097): runs release.sh for two commits and
# then rollback.sh, against the real compose file, with a throwaway Postgres in place of Neon
# and no tunnel. It proves that a release starts healthy, that a second one replaces it, and
# that one command brings the first back. Needs Docker; takes a few minutes the first time.
#
#   deploy/drill.sh            # leaves nothing behind
set -euo pipefail

SRC=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
export AFTERGLOW_ROOT=$WORK/srv AFTERGLOW_ENV_DIR=$WORK/etc AFTERGLOW_REPO=$WORK/srv/repo
ENV_NAME=staging
PROJECT=afterglow-$ENV_NAME-drill

cleanup() {
  (cd "$AFTERGLOW_REPO" 2>/dev/null && RELEASE=x DEPLOY_ENV=$ENV_NAME DOCKER_GID=0 \
    docker compose -p "$PROJECT" -f deploy/compose.yml -f "$WORK/drill.override.yml" down -v --remove-orphans >/dev/null 2>&1) || true
  docker image rm "afterglow-backend:${A:-none}" "afterglow-backend:${B:-none}" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# A clone holding the working tree as commit A, and A plus one line as commit B.
mkdir -p "$AFTERGLOW_ROOT" "$AFTERGLOW_ENV_DIR"
git clone --quiet --no-local "$SRC" "$AFTERGLOW_REPO"
rsync -a --delete --exclude .git --exclude node_modules --exclude .next --exclude .venv \
  --exclude test-results "$SRC/" "$AFTERGLOW_REPO/"
cd "$AFTERGLOW_REPO"
git -c user.name=drill -c user.email=drill@localhost add -A >/dev/null
git -c user.name=drill -c user.email=drill@localhost commit --quiet --allow-empty -m "drill A"
A=$(git rev-parse --short=12 HEAD)
echo "# drill" >>backend/README.drill
git -c user.name=drill -c user.email=drill@localhost add -A >/dev/null
git -c user.name=drill -c user.email=drill@localhost commit --quiet -m "drill B"
B=$(git rev-parse --short=12 HEAD)

# DRILL_CA_BUNDLE: a machine whose network intercepts TLS (a corporate proxy, some sandboxes)
# builds the two images here with that CA trusted; release.sh then finds them and skips its
# own build. Elsewhere release.sh builds them itself, as it does on the server.
if [ -n "${DRILL_CA_BUNDLE:-}" ]; then
  for c in "$A" "$B"; do
    ctx=$WORK/ctx-${c:0:12}
    mkdir -p "$ctx"
    git archive "$c" backend | tar -x -C "$ctx"
    cp "$DRILL_CA_BUNDLE" "$ctx/backend/drill-ca.crt"
    sed -i '0,/^WORKDIR \/app/s##COPY drill-ca.crt /etc/ssl/certs/drill-ca.crt\nENV SSL_CERT_FILE=/etc/ssl/certs/drill-ca.crt\nWORKDIR /app#' "$ctx/backend/Dockerfile"
    docker build --quiet -t "afterglow-backend:${c:0:12}" "$ctx/backend" >/dev/null
  done
fi

cat >"$WORK/drill.override.yml" <<'YAML'
services:
  postgres:
    image: postgres:16-alpine
    environment: { POSTGRES_USER: app, POSTGRES_PASSWORD: drill-password-0123, POSTGRES_DB: afterglow }
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U app"], interval: 2s, retries: 30 }
  migrate:
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_healthy } }
  api:
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_healthy } }
  tunnel:
    profiles: [disabled]
YAML
export AFTERGLOW_COMPOSE_EXTRA="-f $WORK/drill.override.yml"

KEY=$(python3 -c 'import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())')
rand() { python3 -c 'import secrets;print(secrets.token_urlsafe(36))'; }
cat >"$AFTERGLOW_ENV_DIR/$ENV_NAME.env" <<ENV
ENVIRONMENT=staging
DATABASE_URL=postgresql+asyncpg://app:drill-password-0123@postgres:5432/afterglow
SECRET_KEY=$(rand)
DATA_ENCRYPTION_KEY=$KEY
CORS_ORIGINS=https://staging.afterglow.test
PUBLIC_WEB_URL=https://staging.afterglow.test
PUBLIC_API_URL=https://api-staging.afterglow.test
SESSION_COOKIE_DOMAIN=afterglow.test
SESSION_COOKIE_NAME=ag_staging_session
TURNSTILE_SECRET_KEY=drill-turnstile-secret
RENDER_KEY=$(rand)
EMAIL_PROVIDER=brevo
BREVO_API_KEY=drill-brevo-key-not-real
BREVO_WEBHOOK_TOKEN=$(rand)
EMAIL_FROM_ADDRESS=no-reply@afterglow.test
S3_ENDPOINT_URL=https://drill.r2.afterglow.test
S3_PUBLIC_ENDPOINT_URL=https://drill.r2.afterglow.test
S3_REGION=auto
S3_ACCESS_KEY=drill-access-key
S3_SECRET_KEY=drill-secret-key-not-real
S3_BUCKET_MEDIA=afterglow-staging-media
S3_BUCKET_UPLOADS=afterglow-staging-uploads
MEDIA_PUBLIC_URL=https://media-staging.afterglow.test
MEDIA_TOKEN_KEYS=k1:$(rand)
LIVEKIT_URL=wss://drill.livekit.afterglow.test
LIVEKIT_API_URL=https://drill.livekit.afterglow.test
LIVEKIT_API_KEY=APIdrill
LIVEKIT_API_SECRET=$(rand)
LLM_PROVIDER=none
PAYMENTS_PROVIDER=none
VAT_RATE_PCT=7.5
SENTRY_DSN=https://key@o1.ingest.sentry.afterglow.test/2
COUNTRY_HEADER=cf-ipcountry
CITY_HEADER=cf-ipcity
CLIENT_IP_HEADER=cf-connecting-ip
TUNNEL_TOKEN=drill-tunnel-token-unused
ENV
: >"$AFTERGLOW_ENV_DIR/$ENV_NAME.tunnel.env"

# release.sh names the project afterglow-<env>; the drill uses its own name for safety.
sed -i "s/-p \"afterglow-\$ENV_NAME\"/-p \"$PROJECT\"/" deploy/release.sh deploy/rollback.sh

# shellcheck disable=SC2086 # AFTERGLOW_COMPOSE_EXTRA is a list of options
live_release() {
  RELEASE=x DEPLOY_ENV=$ENV_NAME DOCKER_GID=0 docker compose -p "$PROJECT" -f deploy/compose.yml \
    $AFTERGLOW_COMPOSE_EXTRA exec -T api printenv RELEASE
}

echo "== release A"
deploy/release.sh "$ENV_NAME" "$A"
[ "$(live_release)" = "${A:0:12}" ] || { echo "FAIL: A is not live"; exit 1; }
# The workers and beat run too: the API sees the worker heartbeat, and nothing is restarting.
# shellcheck disable=SC2086
workers_ok() {
  for _ in $(seq 45); do
    if RELEASE=x DEPLOY_ENV=$ENV_NAME DOCKER_GID=0 docker compose -p "$PROJECT" -f deploy/compose.yml \
      $AFTERGLOW_COMPOSE_EXTRA exec -T api python -c "import json,sys,urllib.request; r=json.load(urllib.request.urlopen('http://localhost:8000/api/v1/health/ready', timeout=3)); sys.exit(0 if r['checks']['worker'] == 'ok' else 1)" 2>/dev/null; then
      restarting=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter status=restarting -q)
      [ -z "$restarting" ] && return 0
    fi
    sleep 2
  done
  echo "FAIL: workers not healthy"
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}} {{.Status}}'
  for c in $(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --filter status=restarting --format '{{.Names}}'); do
    echo "--- $c"
    docker logs --tail 12 "$c" 2>&1
  done
  return 1
}
workers_ok
echo "== release B"
deploy/release.sh "$ENV_NAME" "$B"
[ "$(live_release)" = "${B:0:12}" ] || { echo "FAIL: B is not live"; exit 1; }
workers_ok
echo "== rollback"
deploy/rollback.sh "$ENV_NAME"
[ "$(live_release)" = "${A:0:12}" ] || { echo "FAIL: rollback did not bring A back"; exit 1; }
# A second rollback must not return to B, the release just rolled back from.
if deploy/rollback.sh "$ENV_NAME" 2>"$WORK/second.err"; then
  echo "FAIL: a second rollback went back to the bad release"
  exit 1
fi
grep -q "no earlier release" "$WORK/second.err"
cat "$AFTERGLOW_ROOT/$ENV_NAME/releases"
echo "✓ drill passed: release, release, rollback, and no return to the bad release"

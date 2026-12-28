#!/usr/bin/env bash
# Deploys one git commit of the API, workers and beat to one environment on this server (D-097).
#
#   deploy/release.sh production 3f2c1a9e...      # what the deploy workflow runs over SSH
#
# 1. Checks the environment's settings (deploy/check_env.py, then the API's own validation).
# 2. Builds afterglow-backend:<commit> (and the media sandbox image if this server lacks it).
# 3. Runs database migrations, which must work with the release before (expand, then
#    contract in a later release), so rollback.sh never needs to undo one.
# 4. Starts the new release, waits until the API answers healthy, and records it.
# If any step fails, the release before keeps running: nothing is replaced until step 4.
set -euo pipefail
# Everything below is one block, read whole before it runs: the checkout below may replace
# this file with another release's copy.
{

ENV_NAME=${1:?usage: release.sh staging|production <git-commit>}
COMMIT=${2:?usage: release.sh staging|production <git-commit>}
case "$ENV_NAME" in staging | production) ;; *) echo "unknown environment $ENV_NAME" >&2; exit 2 ;; esac
[[ "$COMMIT" =~ ^[0-9a-f]{7,40}$ ]] || { echo "not a commit id: $COMMIT" >&2; exit 2; }

ROOT=${AFTERGLOW_ROOT:-/srv/afterglow}
REPO=${AFTERGLOW_REPO:-$ROOT/repo}
ENV_FILE=${AFTERGLOW_ENV_DIR:-/etc/afterglow}/$ENV_NAME.env
STATE=$ROOT/$ENV_NAME
DOCKER=${DOCKER:-docker}
KEEP=${KEEP_RELEASES:-5}
HEALTH_TRIES=${HEALTH_TRIES:-30}

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }

cd "$REPO"
git fetch --quiet origin "$COMMIT" 2>/dev/null || git fetch --quiet origin
COMMIT=$(git rev-parse --verify "$COMMIT^{commit}")
SHORT=${COMMIT:0:12}
git -c advice.detachedHead=false checkout --quiet --detach "$COMMIT"
log "release $SHORT to $ENV_NAME"

log "checking settings"
python3 deploy/check_env.py server --env "$ENV_NAME" --env-file "$ENV_FILE"

mkdir -p "$STATE/sandbox" "$STATE/scratch"
export AFTERGLOW_ROOT=$ROOT AFTERGLOW_ENV_DIR=${AFTERGLOW_ENV_DIR:-/etc/afterglow} DEPLOY_ENV=$ENV_NAME RELEASE=$SHORT
DOCKER_GID=$(stat -c %g /var/run/docker.sock)
export DOCKER_GID
# AFTERGLOW_COMPOSE_EXTRA: extra "-f file" options, for the local drill (deploy/drill.sh) only.
# shellcheck disable=SC2086
compose() { $DOCKER compose -p "afterglow-$ENV_NAME" -f deploy/compose.yml ${AFTERGLOW_COMPOSE_EXTRA:-} "$@"; }

if ! $DOCKER image inspect "afterglow-backend:$SHORT" >/dev/null 2>&1; then
  log "building afterglow-backend:$SHORT"
  $DOCKER build --quiet -t "afterglow-backend:$SHORT" backend >/dev/null
fi
SANDBOX_IMAGE=$(grep -oE 'afterglow-media-sandbox:[0-9]+' backend/app/core/config.py | head -1)
if ! $DOCKER image inspect "$SANDBOX_IMAGE" >/dev/null 2>&1; then
  log "building $SANDBOX_IMAGE (once per sandbox version)"
  $DOCKER build --quiet -t "$SANDBOX_IMAGE" --build-arg WHISPER_MODELS="${WHISPER_MODELS:-small}" infra/sandbox >/dev/null
fi

log "validating settings inside the image"
$DOCKER run --rm --env-file "$ENV_FILE" -e RELEASE="$SHORT" "afterglow-backend:$SHORT" \
  python -c "from app.core.config import get_settings; get_settings()"

log "migrating the database"
compose run --rm migrate

log "starting the release"
compose up -d --remove-orphans --wait --wait-timeout 180 api
compose up -d --remove-orphans

log "waiting for the API to report ready"
ok=0
for _ in $(seq "$HEALTH_TRIES"); do
  if compose exec -T api python -c "import urllib.request,sys; r=urllib.request.urlopen('http://localhost:8000/api/v1/health/ready', timeout=3); sys.exit(0 if r.status == 200 else 1)" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 2
done
if [ "$ok" != 1 ]; then
  log "the API did not become ready: run deploy/rollback.sh $ENV_NAME"
  exit 1
fi

# releases: one line per release, newest last: <commit> <UTC time it went live>. rollback.sh
# reads it, and the time is the point to restore the database to if one ever must be.
printf '%s %s\n' "$SHORT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$STATE/releases"
log "live: $SHORT"

# Keep the images of the last $KEEP releases of every environment, so a rollback never builds.
# Remove older released images, and images never released (a failed release) after a week;
# an image built ahead of its release is left alone.
released=$(cat "$ROOT"/*/releases 2>/dev/null | cut -d' ' -f1 | sort -u)
keep=$(for f in "$ROOT"/*/releases; do tail -n "$KEEP" "$f" | cut -d' ' -f1; done | sort -u)
week_ago=$(date -u -d '7 days ago' +%s)
$DOCKER image ls --format '{{.Tag}}' afterglow-backend | while read -r tag; do
  grep -qx "$tag" <<<"$keep" && continue
  if grep -qx "$tag" <<<"$released"; then
    $DOCKER image rm "afterglow-backend:$tag" >/dev/null 2>&1 || true
  else
    created=$(date -u -d "$($DOCKER image inspect -f '{{.Created}}' "afterglow-backend:$tag")" +%s)
    [ "$created" -lt "$week_ago" ] && { $DOCKER image rm "afterglow-backend:$tag" >/dev/null 2>&1 || true; }
  fi
done
exit 0
}

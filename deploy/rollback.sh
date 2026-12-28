#!/usr/bin/env bash
# Puts the API, workers and beat of one environment back on an earlier release, in seconds:
# its image is still on this server (release.sh keeps the last five). No build, no migration:
# migrations are written to work with the release before them (D-097).
#
#   deploy/rollback.sh production            # back to the release before the live one
#   deploy/rollback.sh production 3f2c1a9e   # back to that release
#
# The web app and the media edge roll back on their own platforms; the rollback workflow
# (.github/workflows/rollback.yml) does all three with one command.
set -euo pipefail

ENV_NAME=${1:?usage: rollback.sh staging|production [release]}
TARGET=${2:-}
case "$ENV_NAME" in staging | production) ;; *) echo "unknown environment $ENV_NAME" >&2; exit 2 ;; esac

ROOT=${AFTERGLOW_ROOT:-/srv/afterglow}
REPO=${AFTERGLOW_REPO:-$ROOT/repo}
STATE=$ROOT/$ENV_NAME
DOCKER=${DOCKER:-docker}
RELEASES=$STATE/releases

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }

[ -s "$RELEASES" ] || { echo "no releases recorded for $ENV_NAME" >&2; exit 1; }
CURRENT=$(tail -n 1 "$RELEASES" | cut -d' ' -f1)
if [ -z "$TARGET" ]; then
  # The newest release that is neither the live one nor one already rolled back from.
  TARGET=$(awk -v cur="$CURRENT" '
    { lines[NR] = $1; for (i = 3; i <= NF; i++) if ($i ~ /^from=/) bad[substr($i, 6)] = 1 }
    END { for (n = NR; n >= 1; n--) if (lines[n] != cur && !(lines[n] in bad)) { print lines[n]; exit } }
  ' "$RELEASES")
  [ -n "$TARGET" ] || { echo "no earlier release to go back to" >&2; exit 1; }
fi
TARGET=${TARGET:0:12}
grep -q "^$TARGET" "$RELEASES" || { echo "$TARGET was never released to $ENV_NAME" >&2; exit 1; }
TARGET=$(grep "^$TARGET" "$RELEASES" | tail -n 1 | cut -d' ' -f1)
$DOCKER image inspect "afterglow-backend:$TARGET" >/dev/null 2>&1 || {
  echo "the image for $TARGET is gone; deploy it again with release.sh" >&2
  exit 1
}

log "rolling $ENV_NAME back: $CURRENT → $TARGET"
cd "$REPO"
export AFTERGLOW_ROOT=$ROOT AFTERGLOW_ENV_DIR=${AFTERGLOW_ENV_DIR:-/etc/afterglow} DEPLOY_ENV=$ENV_NAME RELEASE=$TARGET
DOCKER_GID=$(stat -c %g /var/run/docker.sock)
export DOCKER_GID
# The compose file of the target release, so its services match its code.
git show "$TARGET:deploy/compose.yml" >"$STATE/compose.rollback.yml"
# shellcheck disable=SC2086 # AFTERGLOW_COMPOSE_EXTRA: extra "-f file" options (local drill only)
$DOCKER compose -p "afterglow-$ENV_NAME" -f "$STATE/compose.rollback.yml" ${AFTERGLOW_COMPOSE_EXTRA:-} \
  up -d --remove-orphans --wait --wait-timeout 180
printf '%s %s rollback from=%s\n' "$TARGET" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$CURRENT" >>"$RELEASES"
log "live: $TARGET"

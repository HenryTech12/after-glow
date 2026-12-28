#!/usr/bin/env bash
# Restores one encrypted backup into a database you name (D-098). See docs/RUNBOOK.md,
# "Restore the database", for when and where: normally into a new Neon branch first, to look
# before anything replaces production.
#
#   deploy/backup/restore.sh <backup.dump.age | s3 key> <target postgresql:// URL> <age key file>
#
# The target must be empty. The private backup key (age-keygen output) never lives in CI or
# on the server: bring it from where you keep it offline.
set -euo pipefail

SOURCE=${1:?usage: restore.sh <file.dump.age | postgres/production/…> <target url> <key file>}
TARGET=${2:?target database URL}
KEY=${3:?age private key file}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }

if [ -f "$SOURCE" ]; then
  cp "$SOURCE" "$WORK/backup.age"
  [ -f "$SOURCE.sha256" ] && cp "$SOURCE.sha256" "$WORK/backup.age.sha256"
else
  : "${BACKUP_BUCKET:?}" "${BACKUP_S3_ENDPOINT_URL:?}" "${BACKUP_S3_ACCESS_KEY:?}" "${BACKUP_S3_SECRET_KEY:?}"
  export AWS_ACCESS_KEY_ID=$BACKUP_S3_ACCESS_KEY AWS_SECRET_ACCESS_KEY=$BACKUP_S3_SECRET_KEY AWS_DEFAULT_REGION=auto
  aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "s3://$BACKUP_BUCKET/$SOURCE" "$WORK/backup.age"
  aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "s3://$BACKUP_BUCKET/$SOURCE.sha256" "$WORK/backup.age.sha256"
fi
if [ -f "$WORK/backup.age.sha256" ]; then
  [ "$(sha256sum "$WORK/backup.age" | cut -d' ' -f1)" = "$(cat "$WORK/backup.age.sha256")" ] || {
    echo "checksum mismatch: the backup file is damaged" >&2
    exit 1
  }
  log "checksum ok"
fi

existing=$(psql "$TARGET" -XAtq -c "select count(*) from pg_tables where schemaname = 'public'")
[ "$existing" = 0 ] || { echo "the target database is not empty ($existing tables): restore into an empty one" >&2; exit 2; }

log "decrypting"
age --decrypt --identity "$KEY" --output "$WORK/backup.dump" "$WORK/backup.age"
log "restoring"
pg_restore --dbname="$TARGET" --no-owner --no-privileges --exit-on-error "$WORK/backup.dump"
log "restored: migration $(psql "$TARGET" -XAtq -c 'select version_num from alembic_version'), $(psql "$TARGET" -XAtq -c 'select count(*) from users') accounts"

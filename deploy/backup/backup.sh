#!/usr/bin/env bash
# Daily Postgres backup with a tested restore (D-098). Run by .github/workflows/backup.yml;
# runs the same way on a laptop.
#
#   1. pg_dump the database (custom format, one consistent snapshot).
#   2. Restore that dump into an empty throwaway database (RESTORE_TEST_URL) and check it:
#      the same tables as the source, the same migration version, every row count printed,
#      and accounts present. A dump that does not restore is a failure, not a backup.
#   3. Encrypt it to the backup key's public half (age), so the bucket alone reveals nothing.
#   4. Upload it to R2 (or copy it to BACKUP_LOCAL_DIR) and check the stored size.
#   5. With a drill key (BACKUP_DRILL_IDENTITY_FILE, RESTORE_DRILL_URL): read the stored copy
#      back, check its checksum, decrypt it and restore it into a second empty database, and
#      compare it with the first restore. That proves the file in the bucket restores, not
#      only the dump on this machine.
#
# Needs: pg_dump, pg_restore, psql (Postgres 16 client), age, and for R2 the aws CLI.
# Settings (environment): BACKUP_DATABASE_URL, RESTORE_TEST_URL, BACKUP_AGE_RECIPIENT, and
# either BACKUP_LOCAL_DIR or BACKUP_BUCKET + BACKUP_S3_ENDPOINT_URL + BACKUP_S3_ACCESS_KEY +
# BACKUP_S3_SECRET_KEY. BACKUP_LABEL names the environment (default production).
# The file is encrypted to BACKUP_AGE_RECIPIENT (yours, kept offline) and, with a drill key, to
# the drill key's public half too.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?the database to back up (postgresql://…, Neon direct host)}"
: "${RESTORE_TEST_URL:?an empty throwaway database to test the restore in}"
: "${BACKUP_AGE_RECIPIENT:?the public backup key (age1…)}"
LABEL=${BACKUP_LABEL:-production}
STAMP=$(date -u +%Y-%m-%dT%H%M%SZ)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
DUMP=$WORK/afterglow-$LABEL-$STAMP.dump
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
q() { psql "$1" -XAtq -v ON_ERROR_STOP=1 -c "$2"; }

DRILL=0
if [ -n "${BACKUP_DRILL_IDENTITY_FILE:-}" ]; then
  : "${RESTORE_DRILL_URL:?a second empty database for the round-trip restore}"
  DRILL=1
fi
for target in "$RESTORE_TEST_URL" ${RESTORE_DRILL_URL:+"$RESTORE_DRILL_URL"}; do
  if [ "$BACKUP_DATABASE_URL" = "$target" ]; then
    echo "a restore database must not be the database being backed up" >&2
    exit 2
  fi
  tables=$(q "$target" "select count(*) from pg_tables where schemaname = 'public'") || {
    echo "cannot connect to a restore database" >&2
    exit 2
  }
  if [ "$tables" != 0 ]; then
    echo "a restore database is not empty: the restore tests need empty databases" >&2
    exit 2
  fi
done

log "dumping $LABEL"
pg_dump "$BACKUP_DATABASE_URL" --format=custom --compress=9 --no-owner --no-privileges --file="$DUMP"
log "dump: $(du -h "$DUMP" | cut -f1)"

log "restoring into the throwaway database"
pg_restore --dbname="$RESTORE_TEST_URL" --no-owner --no-privileges --exit-on-error "$DUMP"

tables_sql="select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'public'"
source_tables=$(q "$BACKUP_DATABASE_URL" "$tables_sql")
restored_tables=$(q "$RESTORE_TEST_URL" "$tables_sql")
if [ "$source_tables" != "$restored_tables" ]; then
  echo "restore check failed: the restored tables differ from the source" >&2
  exit 1
fi
source_version=$(q "$BACKUP_DATABASE_URL" "select version_num from alembic_version")
restored_version=$(q "$RESTORE_TEST_URL" "select version_num from alembic_version")
if [ "$source_version" != "$restored_version" ]; then
  echo "restore check failed: migration $restored_version restored, source is at $source_version" >&2
  exit 1
fi
log "restored $(tr ',' '\n' <<<"$restored_tables" | wc -l) tables at migration $restored_version"
# count_rows <url>: every table's row count, one "table count" line each.
count_rows() {
  local t
  for t in ${restored_tables//,/ }; do
    printf '%s %s\n' "$t" "$(q "$1" "select count(*) from \"$t\"")"
  done
}
count_rows "$RESTORE_TEST_URL" >"$WORK/counts"
total=0
while read -r t n; do
  total=$((total + n))
  printf '  %-36s %s\n' "$t" "$n"
done <"$WORK/counts"
users=$(q "$RESTORE_TEST_URL" "select count(*) from users")
log "restored rows: $total (accounts: $users)"
if [ "${BACKUP_ALLOW_EMPTY:-0}" != 1 ] && [ "$users" = 0 ]; then
  echo "restore check failed: no accounts in the restored copy (BACKUP_ALLOW_EMPTY=1 for a new database)" >&2
  exit 1
fi

log "encrypting"
recipients=(--recipient "$BACKUP_AGE_RECIPIENT")
if [ "$DRILL" = 1 ]; then recipients+=(--recipient "$(age-keygen -y "$BACKUP_DRILL_IDENTITY_FILE")"); fi
age --encrypt "${recipients[@]}" --output "$DUMP.age" "$DUMP"
sha256sum "$DUMP.age" | cut -d' ' -f1 >"$DUMP.age.sha256"
size=$(stat -c %s "$DUMP.age")
name=$(basename "$DUMP.age")

if [ -n "${BACKUP_LOCAL_DIR:-}" ]; then
  mkdir -p "$BACKUP_LOCAL_DIR"
  cp "$DUMP.age" "$DUMP.age.sha256" "$BACKUP_LOCAL_DIR/"
  log "stored $BACKUP_LOCAL_DIR/$name ($size bytes)"
else
  : "${BACKUP_BUCKET:?}" "${BACKUP_S3_ENDPOINT_URL:?}" "${BACKUP_S3_ACCESS_KEY:?}" "${BACKUP_S3_SECRET_KEY:?}"
  export AWS_ACCESS_KEY_ID=$BACKUP_S3_ACCESS_KEY AWS_SECRET_ACCESS_KEY=$BACKUP_S3_SECRET_KEY
  export AWS_DEFAULT_REGION=auto
  key="postgres/$LABEL/$name"
  aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "$DUMP.age" "s3://$BACKUP_BUCKET/$key"
  aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "$DUMP.age.sha256" "s3://$BACKUP_BUCKET/$key.sha256"
  stored=$(aws s3api head-object --endpoint-url "$BACKUP_S3_ENDPOINT_URL" --bucket "$BACKUP_BUCKET" --key "$key" --query ContentLength --output text)
  if [ "$stored" != "$size" ]; then
    echo "upload check failed: stored $stored bytes, expected $size" >&2
    exit 1
  fi
  log "stored s3://$BACKUP_BUCKET/$key ($size bytes)"
fi

if [ "$DRILL" = 1 ]; then
  log "round trip: reading the stored copy back"
  if [ -n "${BACKUP_LOCAL_DIR:-}" ]; then
    cp "$BACKUP_LOCAL_DIR/$name" "$WORK/back.age"
    cp "$BACKUP_LOCAL_DIR/$name.sha256" "$WORK/back.age.sha256"
  else
    aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "s3://$BACKUP_BUCKET/$key" "$WORK/back.age"
    aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT_URL" "s3://$BACKUP_BUCKET/$key.sha256" "$WORK/back.age.sha256"
  fi
  [ "$(sha256sum "$WORK/back.age" | cut -d' ' -f1)" = "$(cat "$WORK/back.age.sha256")" ] || {
    echo "round trip failed: the stored copy does not match its checksum" >&2
    exit 1
  }
  age --decrypt --identity "$BACKUP_DRILL_IDENTITY_FILE" --output "$WORK/back.dump" "$WORK/back.age"
  pg_restore --dbname="$RESTORE_DRILL_URL" --no-owner --no-privileges --exit-on-error "$WORK/back.dump"
  count_rows "$RESTORE_DRILL_URL" >"$WORK/counts.drill"
  if ! cmp -s "$WORK/counts" "$WORK/counts.drill"; then
    echo "round trip failed: the stored copy restores to different rows" >&2
    diff "$WORK/counts" "$WORK/counts.drill" >&2 || true
    exit 1
  fi
  log "round trip: the stored copy restores to the same $total rows"
fi
log "backup complete"

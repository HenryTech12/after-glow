#!/bin/sh
# Creates the private media and upload buckets in local MinIO. Idempotent.
set -eu
mc alias set local http://minio:9000 "$S3_ACCESS_KEY" "$S3_SECRET_KEY"
for bucket in "$S3_BUCKET_MEDIA" "$S3_BUCKET_UPLOADS"; do
  mc mb --ignore-existing "local/$bucket"
  mc anonymous set none "local/$bucket"
done

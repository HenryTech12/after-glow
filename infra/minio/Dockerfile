# Local and CI object storage (D-070). The minio/minio and minio/mc images are no longer
# published on Docker Hub, so MinIO is built from source at a pinned commit. Production uses
# Cloudflare R2; this is for development and tests only.
FROM golang:1.24-alpine AS build
ARG MINIO_VERSION=v0.0.0-20260212201848-7aac2a2c5b7c
RUN CGO_ENABLED=0 GOBIN=/out go install "github.com/minio/minio@${MINIO_VERSION}"

FROM alpine:3.20
RUN adduser -D -u 10002 minio && mkdir /data && chown minio /data
COPY --from=build /out/minio /usr/local/bin/minio
USER minio
# No update checks (they would reach dl.min.io).
ENV MINIO_UPDATE=off
EXPOSE 9000 9001
ENTRYPOINT ["minio"]
CMD ["server", "/data", "--console-address", ":9001"]
HEALTHCHECK --interval=5s --timeout=3s --retries=20 \
  CMD wget -q -O /dev/null http://127.0.0.1:9000/minio/health/ready || exit 1

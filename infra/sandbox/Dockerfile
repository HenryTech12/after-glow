# The media sandbox (D-070): ffprobe (and FFmpeg, Increment 7) on untrusted uploads. Run only as
# app.integrations.sandbox runs it: --network none, read-only root, user 65534, no capabilities,
# CPU/memory/process/time limits, and a relay socket to one object mounted at /relay.
FROM ubuntu:24.04
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg socat \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 probe /usr/local/bin/probe
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT []

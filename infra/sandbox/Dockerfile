# The media sandbox (D-070, D-071, D-073): ffprobe, FFmpeg and speech-to-text on untrusted
# uploads. Run only as app.integrations.sandbox runs it: --network none, read-only root, user
# 65534, no capabilities, CPU/memory/process/time limits, and a relay socket to one object
# mounted at /relay.
#
# Speech-to-text models are fetched here, at build time only, at the exact revisions in
# whisper-models.lock, and every file is checked against its SHA-256: a mismatch fails the
# build. WHISPER_MODELS picks which of them to bake in (STT_MODEL must be one of them):
#   docker build --build-arg WHISPER_MODELS="small" -t afterglow-media-sandbox:3 infra/sandbox

FROM ubuntu:24.04 AS models
ARG WHISPER_MODELS="small"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY whisper-models.lock /tmp/whisper-models.lock
RUN set -eu; \
    for model in $WHISPER_MODELS; do \
      grep -E "^${model}[[:space:]]" /tmp/whisper-models.lock > /tmp/files || { echo "no model ${model} in whisper-models.lock" >&2; exit 1; }; \
      mkdir -p "/models/${model}"; \
      while read -r name revision sha256 file; do \
        curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "/models/${model}/${file}" \
          "https://huggingface.co/Systran/faster-whisper-${model}/resolve/${revision}/${file}"; \
        echo "${sha256}  /models/${model}/${file}" | sha256sum -c -; \
        echo "${revision}" > "/models/${model}/REVISION"; \
      done < /tmp/files; \
      test "$(sort -u /models/${model}/REVISION | wc -l)" -eq 1; \
    done; \
    chmod -R a=rX /models

FROM ubuntu:24.04
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg socat python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
COPY stt-requirements.txt /tmp/stt-requirements.txt
# Every package pinned with its hashes (uv pip compile --generate-hashes stt-requirements.in).
RUN python3 -m venv /opt/stt \
 && /opt/stt/bin/pip install --no-cache-dir --no-deps --require-hashes -r /tmp/stt-requirements.txt \
 && /opt/stt/bin/python -m compileall -q /opt/stt \
 && rm /tmp/stt-requirements.txt
COPY --from=models /models /models
COPY --chmod=0555 probe encode transcribe /usr/local/bin/
ENV HF_HUB_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT []

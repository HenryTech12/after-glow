"""The encoder (spec 7, D-071, D-072). A stage is planned once, then each rendition is its own
task, so the renditions of one job run in parallel on as many workers as there are.

- **h264**: poster frames, every audio track (loudness-normalised AAC stereo, two bitrates)
  and the H.264 ladder, the lowest rung also making the scrub-preview sprite. Rungs up to
  1080p run on `video_h264` with `SANDBOX_ENCODE_CPUS` each; the 1080p rung on `video_h264_hd`
  with `SANDBOX_ENCODE_HD_CPUS`. Once the posters, the audio and the rungs up to 720p are
  done, the master playlist is written and the title is published (duration, size,
  `video_ready_at`); 1080p joins the master playlist when it is done.
- **av1** (queue `video_av1`, low priority), once every H.264 rendition is done: the AV1
  ladder, added to the master playlist when all of it is done. A failure here leaves the title
  playing on H.264.

Each rendition is a row (`renditions`) with its own status and progress, and its own Redis
lock, so a redelivered task never encodes the same thing twice. Done renditions are never made
again: a worker that crashed or a stage that failed resumes where it stopped, and a retry makes
only what failed. After each rendition, `advance` (under the job's row lock) writes the master
playlist when what it lists has changed, publishes, and moves the job on.
"""

import asyncio
import contextlib
import hashlib
import logging
import math
import os
import re
import secrets
import shutil
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from fractions import Fraction
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.core.retry import retry_conflicts
from app.integrations.sandbox import (
    Limits,
    Sandbox,
    SandboxOutputTooLarge,
    SandboxTimeout,
)
from app.integrations.storage import Storage, StorageError
from app.integrations.stt import speech_to_text
from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Episode, Title
from app.modules.subtitles.service import start_auto_subtitles
from app.modules.uploads.models import MediaAsset, ProcessingJob
from app.modules.video_processing import ffmpeg, hls
from app.modules.video_processing.models import Rendition
from app.modules.video_processing.plan import (
    AUDIO_LOW_MAX_HEIGHT,
    HD_MIN_RUNG,
    PUBLISH_MAX_RUNG,
    SPRITE_COLUMNS,
    SPRITE_ROWS,
    Source,
    expected_bytes,
    poster_size,
    poster_times,
    renditions,
    segment_seconds,
    source_from,
    sprite_interval,
    sprite_size,
)
from app.modules.video_processing.plan import Rendition as Planned
from app.modules.video_processing.queue import MediaEnqueue

log = logging.getLogger(__name__)

LOCK_SECONDS = 120
# A rendition handed to the queue is not handed again for this long, unless it starts and fails.
QUEUED_SECONDS = 60 * 60
TICK_SECONDS = 3.0
UPLOAD_THREADS = 8
# A job in an encode stage whose row has not changed for this long has lost its worker.
STALE_AFTER = timedelta(minutes=15)

# Encode seconds per second of film at 1280 by 720 on 2 CPUs (measured, D-071), scaled by the
# picture size, the preset and the CPUs; the time limit is several times this.
X264_SECONDS_PER_SECOND = {
    "ultrafast": 0.08,
    "superfast": 0.11,
    "veryfast": 0.17,
    "faster": 0.28,
    "fast": 0.36,
    "medium": 0.42,
    "slow": 0.62,
    "slower": 1.5,
    "veryslow": 3.0,
}
SVT_PRESET8_SECONDS_PER_SECOND = 1.0
AUDIO_SECONDS_PER_SECOND = 0.04  # per pass
POSTER_SECONDS = 30.0
REFERENCE_PIXELS = 1280 * 720
FULL_HD_PIXELS = 1920 * 1080
MEGABYTE = 1024 * 1024

CACHE_IMMUTABLE = "public, max-age=31536000, immutable"
CACHE_MASTER = "public, max-age=60"
CONTENT_TYPES = {
    ".m3u8": "application/vnd.apple.mpegurl",
    ".m4s": "video/iso.segment",
    ".mp4": "video/mp4",
    ".jpg": "image/jpeg",
    ".vtt": "text/vtt",
}


class EncodeFailed(Exception):
    """A rendition could not be made; the message is shown in the Studio."""


@dataclass
class Context:
    job_id: str
    asset_id: str
    title_id: str
    url_key: str
    size: int
    prefix: str
    source: Source


def _now() -> datetime:
    return datetime.now(UTC)


def media_prefix(title_id: str, asset_id: str) -> str:
    return f"titles/{title_id}/{asset_id}"


# ---- Cost model -------------------------------------------------------------------------------


def cpus_for(r: Planned, settings: Settings) -> int:
    """CPUs for one rendition (D-072): the H.264 HD rungs get the most, the 720p rung (the
    last one the title waits for before it is published) more than the rest, everything else
    the same few; never more than the worker has."""
    want = settings.sandbox_encode_cpus
    if r.kind == "video" and r.codec == "h264":
        if r.rung >= HD_MIN_RUNG:
            want = settings.sandbox_encode_hd_cpus
        elif r.rung == PUBLISH_MAX_RUNG:
            want = settings.sandbox_encode_720p_cpus
    return max(1, min(want, os.cpu_count() or want))


def encode_seconds_estimate(
    r: Planned, duration_sec: float, settings: Settings, cpus: int | None = None
) -> float:
    """Expected encode time of one rendition (no margin): the job's progress weights, and the
    base of its time limit."""
    if r.kind == "posters":
        return POSTER_SECONDS
    if r.kind == "audio":
        return duration_sec * AUDIO_SECONDS_PER_SECOND * 2
    pixels = max(0.15, r.width * r.height / REFERENCE_PIXELS)
    rate = float(Fraction(r.fps)) / 24 if r.fps else 1.0
    # Measured on 2 CPUs; more CPUs help less than in proportion.
    scale = float((2 / (cpus or cpus_for(r, settings))) ** 0.85)
    if r.codec == "h264":
        speed = X264_SECONDS_PER_SECOND[settings.video_h264_preset]
    else:
        # Each SVT-AV1 preset step is roughly 1.4 times the speed of the one before.
        speed = SVT_PRESET8_SECONDS_PER_SECOND * 1.4 ** (8 - settings.video_av1_preset)
    return duration_sec * speed * pixels * max(0.5, rate) * scale


def limits_for(r: Planned, source: Source, settings: Settings) -> Limits:
    cpus = cpus_for(r, settings)
    seconds = (
        settings.sandbox_encode_base_seconds
        + encode_seconds_estimate(r, source.duration_sec, settings, cpus)
        * settings.sandbox_encode_time_safety
    )
    # Memory: FFmpeg itself, decoding the source (its frame threads hold full-size frames),
    # and the encoder's lookahead at the output size (SVT-AV1 needs about twice x264's), plus
    # frames in flight for each extra thread.
    decode = round(384 * source.width * source.height / FULL_HD_PIXELS)
    if r.kind == "video":
        share = r.width * r.height / FULL_HD_PIXELS
        memory = 512 + decode + round(1280 * share * (2 if r.codec == "av1" else 1))
        memory += round(96 * share * max(0, cpus - 2))
    elif r.kind == "posters":
        memory = 512 + decode * 3  # three windows decoded at once
    else:
        memory = 512 + decode
    memory = min(settings.sandbox_encode_memory_max_mb, memory)
    return Limits(
        seconds=seconds,
        memory=f"{memory}m",
        cpus=str(cpus),
        # FFmpeg's and the encoders' threads count against this.
        pids=256,
        # No single output file is larger than a segment, a sprite sheet or a poster.
        file_bytes=1024 * MEGABYTE,
    )


def job_progress(rows: list[Rendition], weights: dict[str, float]) -> float:
    total = sum(weights.get(r.name, 1.0) for r in rows) or 1.0
    done = sum(weights.get(r.name, 1.0) * (1.0 if r.status == "done" else r.progress) for r in rows)
    return round(min(1.0, done / total), 4)


# ---- Locks ------------------------------------------------------------------------------------

_RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
"""
_RENEW = """
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
"""


def lock_key(job_id: str, name: str) -> str:
    """The lock of one rendition of a job."""
    return f"vp:lock:{job_id}:{name}"


def queued_key(job_id: str, name: str) -> str:
    return f"vp:queued:{job_id}:{name}"


class StageLock:
    def __init__(self, redis: Redis, job_id: str, name: str) -> None:
        self.redis = redis
        self.key = lock_key(job_id, name)
        self.token = secrets.token_hex(12)

    async def acquire(self) -> bool:
        return bool(await self.redis.set(self.key, self.token, nx=True, ex=LOCK_SECONDS))

    async def renew(self) -> None:
        await self.redis.eval(_RENEW, 1, self.key, self.token, str(LOCK_SECONDS * 1000))

    async def release(self) -> None:
        await self.redis.eval(_RELEASE, 1, self.key, self.token)


# ---- Storing output ---------------------------------------------------------------------------


def _store(storage: Storage, directory: Path, prefix: str, names: list[str]) -> int:
    def put(name: str) -> int:
        path = directory / name
        cache = CACHE_IMMUTABLE
        return storage.put_media(f"{prefix}/{name}", path, CONTENT_TYPES[path.suffix], cache)

    with ThreadPoolExecutor(max_workers=UPLOAD_THREADS) as pool:
        return sum(pool.map(put, names))


def _outputs(directory: Path, allowed: re.Pattern[str]) -> list[str]:
    """The run's files: every one must be a name FFmpeg was told to write."""
    names = sorted(p.name for p in directory.iterdir())
    unexpected = [n for n in names if not allowed.match(n)]
    if unexpected:
        raise EncodeFailed(f"the encoder wrote unexpected files ({unexpected[0]})")
    return names


def _stats_dict(stats: hls.MediaStats) -> dict[str, Any]:
    return {
        "playlist": stats.playlist,
        "init": stats.init,
        "segments": stats.segments,
        "duration_sec": stats.duration_sec,
        "bytes": stats.bytes,
        "avg_kbps": stats.avg_kbps,
        "peak_kbps": stats.peak_kbps,
    }


def _stats_from(data: dict[str, Any]) -> hls.MediaStats:
    return hls.MediaStats(
        playlist=str(data["playlist"]),
        init=str(data["init"]),
        segments=int(data["segments"]),
        duration_sec=float(data["duration_sec"]),
        bytes=int(data["bytes"]),
        avg_kbps=int(data["avg_kbps"]),
        peak_kbps=int(data["peak_kbps"]),
    )


# ---- One rendition ----------------------------------------------------------------------------


@dataclass
class Result:
    bytes: int
    details: dict[str, Any]
    stats: hls.MediaStats | None = None
    codec_string: str | None = None
    extras: dict[str, Any] | None = None


def _run_sync(
    ctx: Context,
    r: Planned,
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    report: Callable[[float], None],
) -> Result:
    """Makes one rendition in the sandbox and stores it (runs in a worker thread)."""
    duration = ctx.source.duration_sec
    limits = limits_for(r, ctx.source, settings)
    url = storage.read_url(ctx.url_key, int(limits.seconds) + 600)
    max_input = ctx.size * 3 + 256 * MEGABYTE
    folder = f"{ctx.prefix}/{r.name}"
    # A run that stopped part way left files behind: start this rendition clean.
    storage.delete_media_prefix(folder + "/")
    scratch = sandbox.scratch(r.name.replace("_", "-"))
    try:

        def run(args: list[str], share: tuple[float, float] = (0.0, 1.0)) -> str:
            start, width = share
            return sandbox.ffmpeg(
                url,
                args,
                scratch=scratch,
                limits=limits,
                max_input_bytes=max_input,
                max_output_bytes=expected_bytes(r, duration),
                on_progress=lambda at: report(start + width * min(1.0, at / max(duration, 0.1))),
            )

        segment = segment_seconds(ctx.source)
        if r.kind == "posters":
            run(ffmpeg.posters(ctx.source, poster_times(duration), poster_size(ctx.source)))
            names = _outputs(scratch, ffmpeg.POSTER_FILES)
            if not names:
                raise EncodeFailed("no poster frames could be taken")
            size = _store(storage, scratch, folder, names)
            keys = [f"{folder}/{n}" for n in names]
            return Result(bytes=size, details={"keys": keys}, extras={"posters": keys})
        if r.kind == "audio":
            if r.audio_map is None:
                raise EncodeFailed("the audio track is missing from the plan")
            log_text = run(ffmpeg.loudness_measure(r.audio_map), (0.0, 0.5))
            measured = ffmpeg.parse_loudness(log_text)
            run(ffmpeg.audio(r.audio_map, measured, segment), (0.5, 0.5))
            names = _outputs(scratch, ffmpeg.AUDIO_FILES)
            low = hls.read_media_playlist(scratch, "lo.m3u8")
            high = hls.read_media_playlist(scratch, "hi.m3u8")
            size = _store(storage, scratch, folder, names)
            normalised = measured is not None and measured["input_i"] > ffmpeg.SILENT_LUFS
            return Result(
                bytes=size,
                details={
                    "loudness": measured
                    and {k: v for k, v in measured.items() if math.isfinite(v)},
                    "normalised": normalised,
                    "low": _stats_dict(low),
                    "high": _stats_dict(high),
                },
                stats=high,
                codec_string=hls.AAC_LC,
            )
        sprite = None
        if r.sprite:
            interval = sprite_interval(duration)
            sprite = (interval, *sprite_size(ctx.source))
        run(ffmpeg.video(r, ctx.source, segment, settings, sprite, limits_cpus(limits)))
        names = _outputs(scratch, ffmpeg.VIDEO_FILES)
        stats = hls.read_media_playlist(scratch, "index.m3u8")
        codec = hls.video_codec(scratch / stats.init)
        extras = None
        if sprite:
            sheets = sorted(n for n in names if n.startswith("sprite_"))
            if sheets:
                interval, sw, sh = sprite
                vtt = hls.sprite_vtt(
                    duration, interval, (sw, sh), SPRITE_COLUMNS, SPRITE_ROWS, len(sheets)
                )
                (scratch / "thumbnails.vtt").write_text(vtt, encoding="utf-8")
                names.append("thumbnails.vtt")
                extras = {
                    "thumbnails": f"{folder}/thumbnails.vtt",
                    "sprite": {
                        "interval_sec": interval,
                        "width": sw,
                        "height": sh,
                        "columns": SPRITE_COLUMNS,
                        "rows": SPRITE_ROWS,
                        "sheets": len(sheets),
                    },
                }
        size = _store(storage, scratch, folder, names)
        return Result(
            bytes=size,
            details={"playlist": stats.playlist, "init": stats.init},
            stats=stats,
            codec_string=codec,
            extras=extras,
        )
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


def limits_cpus(limits: Limits) -> int:
    return max(1, round(float(limits.cpus)))


def display_name(r: Planned) -> str:
    if r.kind == "posters":
        return "the poster frames"
    if r.kind == "audio":
        return f"the {r.label} audio" if r.label else "an audio track"
    return f"{'H.264' if r.codec == 'h264' else 'AV1'} {r.rung}p"


def _message(r: Planned, err: Exception) -> str:
    what = display_name(r)
    if isinstance(err, SandboxTimeout):
        return f"Encoding {what} took longer than its time limit. Retry, or upload a shorter cut."
    if isinstance(err, SandboxOutputTooLarge):
        return f"Encoding {what} produced far more data than it should. Retry in a moment."
    if isinstance(err, StorageError):
        return f"Storing {what} failed: storage is not answering. Retry in a moment."
    if isinstance(err, (EncodeFailed, hls.PlaylistError)):
        return f"Encoding {what} failed: {err}."
    return f"Encoding {what} failed: {str(err)[:200].rstrip('.! ')}."


# ---- The stage --------------------------------------------------------------------------------


async def _ensure_rows(
    db: AsyncSession, job: ProcessingJob, plan: list[Planned]
) -> list[Rendition]:
    rows = {
        r.name: r
        for r in (await db.scalars(select(Rendition).where(Rendition.job_id == job.id))).all()
    }
    for position, p in enumerate(plan):
        if p.name in rows:
            continue
        row = Rendition(
            id=f"rnd_{secrets.token_hex(8)}",
            job_id=job.id,
            asset_id=job.asset_id,
            stage=p.stage,
            kind=p.kind,
            name=p.name,
            position=position,
            codec=p.codec,
            status="pending",
            progress=0,
            attempts=0,
            width=p.width or None,
            height=p.height or None,
            language=p.language,
            label=p.label,
            is_default=p.default,
            details={"plan": p.details()},
        )
        db.add(row)
        rows[p.name] = row
    await db.flush()
    return sorted(rows.values(), key=lambda r: r.position)


async def _prepare(
    db: AsyncSession, job: ProcessingJob, asset: MediaAsset
) -> tuple[Context, list[Planned], list[Rendition]]:
    source = source_from(asset.probe or {}, asset.duration_sec)
    plan = renditions(source)
    rows = await _ensure_rows(db, job, plan)
    prefix = asset.media_prefix or media_prefix(job.title_id, asset.id)
    asset.media_prefix = prefix
    ctx = Context(
        job_id=job.id,
        asset_id=asset.id,
        title_id=job.title_id,
        url_key=asset.storage_key,
        size=asset.size,
        prefix=prefix,
        source=source,
    )
    return ctx, plan, rows


def _weights(plan: list[Planned], source: Source, settings: Settings) -> dict[str, float]:
    return {p.name: encode_seconds_estimate(p, source.duration_sec, settings) for p in plan}


async def run_stage(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    redis: Redis,
    enqueue: MediaEnqueue,
    job_id: str,
    stage: str,
) -> str:
    """Plans the job's stage and queues each of its renditions that is not done (each runs as
    its own task). Safe to run again: a rendition already queued, running or done is left
    alone, and one left running by a lost worker is queued again. Returns the job's stage."""
    if stage not in ("h264", "av1"):
        raise ValueError(f"no encoder stage {stage}")

    async def plan_stage() -> tuple[str | None, list[str]]:
        async with sessions() as db:
            job = await db.get(ProcessingJob, job_id, with_for_update=True)
            if job is None:
                return "missing", []
            allowed = ("waiting", "h264") if stage == "h264" else ("av1",)
            if job.stage not in allowed:
                return job.stage, []
            asset = await db.get(MediaAsset, job.asset_id)
            if asset is None or asset.status != "ready" or not asset.probe:
                return job.stage, []
            _ctx, _plan, rows = await _prepare(db, job, asset)
            todo = []
            for row in rows:
                if row.stage != stage or row.status == "done":
                    continue
                # A rendition left running with no lock was cut off (worker crash): made again.
                if row.status in ("running", "failed") and not await redis.exists(
                    lock_key(job_id, row.name)
                ):
                    row.status, row.progress, row.error = "pending", 0, None
                if row.status == "pending":
                    todo.append(row.name)
            job.stage = stage
            job.attempts += 1
            job.updated_at = _now()
            await db.commit()
            return None, todo

    early, todo = await retry_conflicts(plan_stage, f"planning {stage} of {job_id}")
    if early is not None:
        return early
    for name in todo:
        if await redis.set(queued_key(job_id, name), "1", nx=True, ex=QUEUED_SECONDS):
            enqueue(job_id, name)
    # Auto subtitles beside the encoder, on their own queue (D-073), after the video work it
    # publishes with: planned again (a no-op once done) each time a stage is, so a failure
    # here is made up for at the next stage.
    try:
        await start_auto_subtitles(
            sessions, settings, speech_to_text(settings, sandbox), redis, enqueue, job_id
        )
    except Exception:
        log.exception("planning the auto subtitles of %s failed; the encode goes on", job_id)
    if not todo:
        # Everything was made (a worker stopped between the last rendition and the next step).
        return await advance(sessions, storage, settings, redis, enqueue, job_id)
    return stage


async def run_rendition(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    redis: Redis,
    enqueue: MediaEnqueue,
    job_id: str,
    name: str,
) -> str:
    """Makes one rendition, then moves the job on. Returns the job's stage afterwards; "busy"
    when another worker holds this rendition, "done" when it was already made."""
    lock = StageLock(redis, job_id, name)
    if not await lock.acquire():
        return "busy"
    try:
        await redis.delete(queued_key(job_id, name))

        async def start() -> str | tuple[Context, list[Planned]]:
            async with sessions() as db:
                # Lock order everywhere: job, asset, title, renditions (no deadlocks between
                # the parallel renditions of one job).
                job = await db.get(ProcessingJob, job_id, with_for_update=True)
                row = await db.scalar(
                    select(Rendition)
                    .where(Rendition.job_id == job_id, Rendition.name == name)
                    .with_for_update()
                )
                if job is None or row is None:
                    return "missing"
                if row.status == "done":
                    return "done"
                # The job failed or moved on (another rendition failed, a replacement): wait
                # for the retry, which queues what is left.
                if job.stage != row.stage:
                    return job.stage
                asset = await db.get(MediaAsset, job.asset_id)
                if asset is None or not asset.probe:
                    return job.stage
                ctx, plan, _rows = await _prepare(db, job, asset)
                row.status, row.progress, row.error = "running", 0, None
                row.attempts += 1
                row.started_at, row.finished_at = _now(), None
                row.updated_at = job.updated_at = _now()
                await db.commit()
                return ctx, plan

        started = await retry_conflicts(start, f"starting {name} of {job_id}")
        if isinstance(started, str):
            return started
        ctx, plan = started
        planned = {p.name: p for p in plan}
        p = planned.get(name)
        if p is None:
            return "missing"
        weights = _weights(plan, ctx.source, settings)
        failed = await _run_rendition(sessions, storage, sandbox, settings, lock, ctx, p, weights)
    finally:
        with contextlib.suppress(Exception):
            await lock.release()
    if failed:
        message, stage = failed, p.stage

        async def fail() -> str:
            async with sessions() as db:
                job = await db.get(ProcessingJob, job_id, with_for_update=True)
                if job is None:
                    return "missing"
                if job.stage == stage:
                    job.stage = "failed"
                    job.failed_stage = stage
                    job.error = message
                    job.updated_at = _now()
                await record(
                    db,
                    actor=None,
                    action="video.rendition_failed",
                    target_type="title",
                    target_id=job.title_id,
                    details={"job": job.id, "rendition": name, "message": message},
                )
                await db.commit()
                return job.stage

        return await retry_conflicts(fail, f"failing {name} of {job_id}")
    return await advance(sessions, storage, settings, redis, enqueue, job_id)


async def _run_rendition(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    lock: StageLock,
    ctx: Context,
    p: Planned,
    weights: dict[str, float],
) -> str | None:
    """Makes one rendition, writing its progress every few seconds. Returns an error message
    if it failed."""
    progress = [0.0]
    started = time.monotonic()

    def report(value: float) -> None:
        progress[0] = max(progress[0], min(0.99, value))

    task = asyncio.create_task(
        asyncio.to_thread(_run_sync, ctx, p, storage, sandbox, settings, report)
    )
    written = -1.0
    while not task.done():
        await asyncio.wait({task}, timeout=TICK_SECONDS)
        with contextlib.suppress(Exception):
            await lock.renew()
        if progress[0] != written and not task.done():
            written = progress[0]
            await _write_progress(sessions, ctx.job_id, p.name, written, weights)
    elapsed = round(time.monotonic() - started, 2)
    try:
        result = task.result()
    except Exception as err:
        message = _message(p, err)
        log.warning("rendition %s of %s failed: %s", p.name, ctx.job_id, err)

        async def mark_failed() -> None:
            async with sessions() as db:
                await db.execute(
                    update(Rendition)
                    .where(Rendition.job_id == ctx.job_id, Rendition.name == p.name)
                    .values(
                        status="failed",
                        error=message,
                        encode_seconds=elapsed,
                        finished_at=_now(),
                        updated_at=_now(),
                    )
                )
                await db.commit()

        await retry_conflicts(mark_failed, f"recording the failure of {p.name} of {ctx.job_id}")
        return message

    async def finish() -> None:
        async with sessions() as db:
            job = await db.get(ProcessingJob, ctx.job_id, with_for_update=True)
            asset = (
                await db.get(MediaAsset, ctx.asset_id, with_for_update=True)
                if result.extras
                else None
            )
            row = await db.scalar(
                select(Rendition)
                .where(Rendition.job_id == ctx.job_id, Rendition.name == p.name)
                .with_for_update()
            )
            if row is None:
                return
            row.status, row.progress = "done", 1.0
            row.bytes = result.bytes
            row.encode_seconds = elapsed
            row.finished_at = row.updated_at = _now()
            row.details = {**row.details, **result.details}
            row.codec_string = result.codec_string
            if result.stats:
                row.avg_kbps = result.stats.avg_kbps
                row.peak_kbps = result.stats.peak_kbps
                row.segments = result.stats.segments
                row.duration_sec = result.stats.duration_sec
            if asset is not None and result.extras:
                asset.extras = {**asset.extras, **result.extras}
            rows = list(
                (await db.scalars(select(Rendition).where(Rendition.job_id == ctx.job_id))).all()
            )
            if job is not None:
                job.progress = job_progress(rows, weights)
                job.updated_at = _now()
            await db.commit()

    await retry_conflicts(finish, f"finishing {p.name} of {ctx.job_id}")
    return None


async def _write_progress(
    sessions: async_sessionmaker[AsyncSession],
    job_id: str,
    name: str,
    value: float,
    weights: dict[str, float],
) -> None:
    async def write() -> None:
        async with sessions() as db:
            job = await db.get(ProcessingJob, job_id, with_for_update=True)
            if job is None:
                return
            await db.execute(
                update(Rendition)
                .where(Rendition.job_id == job_id, Rendition.name == name)
                .values(progress=round(value, 4), updated_at=_now())
            )
            rows = list(
                (await db.scalars(select(Rendition).where(Rendition.job_id == job_id))).all()
            )
            job.progress = job_progress(rows, weights)
            job.updated_at = _now()
            await db.commit()

    await retry_conflicts(write, f"progress of {name} of {job_id}")


def av1_ready(rows: list[Rendition]) -> bool:
    av1 = [r for r in rows if r.kind == "video" and r.stage == "av1"]
    return bool(av1) and all(r.status == "done" for r in av1)


def masters_for(rows: list[Rendition]) -> dict[str, str]:
    """Every master playlist to store: `master.m3u8` (both ladders), and one per codec
    (`master_h264.m3u8`, and `master_av1.m3u8` once AV1 is done), which players use so a ladder
    is chosen once, by decoding capability, and ABR never switches codec (D-075)."""
    out = {"master.m3u8": master_for(rows), "master_h264.m3u8": master_for(rows, "h264")}
    if av1_ready(rows):
        out["master_av1.m3u8"] = master_for(rows, "av1")
    return out


def master_for(rows: list[Rendition], codec: str | None = None) -> str:
    """The master playlist from the finished renditions: H.264 first, then AV1 once the whole
    AV1 ladder is done (a player choosing AV1 gets every rung). `codec` keeps one ladder."""
    ready = av1_ready(rows)
    wanted = {"h264", "av1"} if codec is None else {codec}
    audio = [
        hls.AudioEntry(
            name=r.name,
            language=r.language or "und",
            label=r.label or r.name,
            default=r.is_default,
            low=_stats_from(r.details["low"]),
            high=_stats_from(r.details["high"]),
        )
        for r in rows
        if r.kind == "audio" and r.status == "done"
    ]
    videos = []
    for r in sorted(
        (
            r
            for r in rows
            if r.kind == "video"
            and r.status == "done"
            and r.stage in wanted
            and (r.stage == "h264" or ready)
        ),
        key=lambda r: (r.stage != "h264", r.height or 0),
    ):
        plan = r.details.get("plan", {})
        videos.append(
            hls.VideoEntry(
                name=r.name,
                codec=r.codec_string or "",
                width=r.width or 0,
                height=r.height or 0,
                fps=float(Fraction(plan.get("fps") or "30")),
                rung=int(plan.get("rung") or r.height or 0),
                stats=hls.MediaStats(
                    playlist=str(r.details.get("playlist", "index.m3u8")),
                    init=str(r.details.get("init", "init.mp4")),
                    segments=r.segments or 0,
                    duration_sec=r.duration_sec or 0,
                    bytes=r.bytes or 0,
                    avg_kbps=r.avg_kbps or 0,
                    peak_kbps=r.peak_kbps or 0,
                ),
            )
        )
    return hls.master_playlist(videos, audio, AUDIO_LOW_MAX_HEIGHT)


def _quality(height: int) -> str:
    if height >= 2160:
        return "4K"
    return "HD" if height >= 720 else "SD"


def _rung(row: Rendition) -> int:
    return int((row.details or {}).get("plan", {}).get("rung") or row.height or 0)


def _publishable(rows: list[Rendition]) -> bool:
    """Posters, every audio track and the H.264 rungs up to 720p are done (D-072)."""
    needed = [
        r for r in rows if r.stage == "h264" and (r.kind != "video" or _rung(r) <= PUBLISH_MAX_RUNG)
    ]
    return bool(needed) and all(r.status == "done" for r in needed)


async def advance(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    settings: Settings,
    redis: Redis,
    enqueue: MediaEnqueue,
    job_id: str,
) -> str:
    """After a rendition is done: under the job's row lock, writes the master playlist when
    what it lists has changed, publishes the title once it can be played, adds higher rungs,
    and moves the job from h264 to av1 to ready. Returns the job's stage."""

    async def step() -> tuple[str, bool, bool]:
        queue_av1 = False
        changed_title = False
        async with sessions() as db:
            job = await db.get(ProcessingJob, job_id, with_for_update=True)
            if job is None:
                return "missing", False, False
            if job.stage not in ("h264", "av1"):
                return job.stage, False, False
            asset = await db.get(MediaAsset, job.asset_id, with_for_update=True)
            if asset is None or not asset.probe:
                return job.stage, False, False
            stage = job.stage
            rows = list(
                (await db.scalars(select(Rendition).where(Rendition.job_id == job_id))).all()
            )
            source = source_from(asset.probe, asset.duration_sec)
            prefix = asset.media_prefix or media_prefix(job.title_id, asset.id)
            publishable = _publishable(rows)
            if publishable:
                masters = masters_for(rows)
                digest = hashlib.sha256(
                    "\n".join(f"{n}\n{t}" for n, t in sorted(masters.items())).encode()
                ).hexdigest()
                if asset.extras.get("master_sha256") != digest:
                    try:
                        for name, text in masters.items():
                            await asyncio.to_thread(
                                storage.put_media,
                                f"{prefix}/{name}",
                                text.encode(),
                                CONTENT_TYPES[".m3u8"],
                                CACHE_MASTER,
                            )
                    except StorageError:
                        log.warning(
                            "storing the master playlist of %s failed", job_id, exc_info=True
                        )
                        job.stage, job.failed_stage = "failed", stage
                        job.error = (
                            "Storing the master playlist failed: storage is not answering. Retry."
                        )
                        job.updated_at = _now()
                        await db.commit()
                        return "failed", False, False
                    asset.extras = {
                        **asset.extras,
                        "master_sha256": digest,
                        "masters": sorted(masters),
                    }
                    changed_title = await _write_title(db, job, asset, rows, source)
            stage_rows = [r for r in rows if r.stage == stage]
            if all(r.status == "done" for r in stage_rows):
                if stage == "h264":
                    job.stage = "av1"
                    queue_av1 = True
                else:
                    job.stage = "ready"
                    await record(
                        db,
                        actor=None,
                        action="video.av1_added",
                        target_type="title",
                        target_id=job.title_id,
                        details={"job": job.id, "master": f"{prefix}/master.m3u8"},
                    )
            weights = _weights(renditions(source), source, settings)
            job.progress = 1.0 if job.stage == "ready" else job_progress(rows, weights)
            job.updated_at = _now()
            await db.commit()
            return job.stage, changed_title, queue_av1

    # Safe to run again: the master playlist is the same bytes from the same rows.
    result, changed_title, queue_av1 = await retry_conflicts(step, f"advancing {job_id}")
    if changed_title:
        await invalidate(redis)
    if queue_av1:
        enqueue(job_id, "av1")
    return result


async def _write_episode(
    db: AsyncSession,
    job: ProcessingJob,
    asset: MediaAsset,
    top: Rendition,
    source: Source,
    first: bool,
) -> bool:
    """An episode's cut (D-079): the episode plays it, measured as a film's would be. The
    series counts as having video (its publish check) from its first ready episode."""
    episode = await db.get(Episode, asset.episode_id, with_for_update=True)
    title = await db.get(Title, job.title_id, with_for_update=True)
    if episode is None or title is None:
        return False
    current = (
        await db.get(MediaAsset, episode.media_asset_id)
        if episode.media_asset_id and episode.media_asset_id != asset.id
        else None
    )
    if current is not None and current.created_at > asset.created_at:
        return False
    episode.duration_sec = round(source.duration_sec, 3)
    episode.runtime_min = max(1, round(source.duration_sec / 60))
    episode.media_asset_id = asset.id
    if episode.video_ready_at is None:
        episode.video_ready_at = _now()
    if title.video_ready_at is None:
        title.video_ready_at = _now()
    await record(
        db,
        actor=None,
        action="video.h264_published" if first else "video.rendition_added",
        target_type="title",
        target_id=job.title_id,
        details={
            "job": job.id,
            "episode": episode.id,
            "top": top.name,
            "master": f"{asset.media_prefix}/master.m3u8",
        },
    )
    return True


async def _write_title(
    db: AsyncSession,
    job: ProcessingJob,
    asset: MediaAsset,
    rows: list[Rendition],
    source: Source,
) -> bool:
    """Publishes the asset (first time) and writes its media to the title: duration, the top
    H.264 rung done so far, `video_ready_at`. A replacement uploaded later wins, whichever
    finishes first. Returns whether the title changed."""
    top = max(
        (r for r in rows if r.kind == "video" and r.stage == "h264" and r.status == "done"),
        key=lambda r: r.height or 0,
    )
    first = asset.published_at is None
    asset.published_at = asset.published_at or _now()
    if asset.episode_id is not None:
        return await _write_episode(db, job, asset, top, source, first)
    title = await db.get(Title, job.title_id, with_for_update=True)
    if title is None:
        return False
    current = (
        await db.get(MediaAsset, title.media_asset_id)
        if title.media_asset_id and title.media_asset_id != asset.id
        else None
    )
    if current is not None and current.created_at > asset.created_at:
        return False
    title.duration_sec = round(source.duration_sec, 3)
    title.runtime_min = max(1, round(source.duration_sec / 60))
    title.video_width, title.video_height = top.width, top.height
    title.quality = _quality(top.height or 0)
    title.media_asset_id = asset.id
    if title.video_ready_at is None:
        title.video_ready_at = _now()
    await record(
        db,
        actor=None,
        action="video.h264_published" if first else "video.rendition_added",
        target_type="title",
        target_id=job.title_id,
        details={"job": job.id, "top": top.name, "master": f"{asset.media_prefix}/master.m3u8"},
    )
    return True


# ---- Recovery ---------------------------------------------------------------------------------


async def recover_stalled(
    sessions: async_sessionmaker[AsyncSession], redis: Redis, enqueue: MediaEnqueue
) -> list[str]:
    """Plans again every encode whose workers went away (no rendition locked, no change for a
    while): their task messages were lost with them. Runs on the beat schedule."""
    cutoff = _now() - STALE_AFTER
    async with sessions() as db:
        jobs = (
            await db.scalars(
                select(ProcessingJob).where(
                    ProcessingJob.stage.in_(("waiting", "h264", "av1")),
                    ProcessingJob.updated_at < cutoff,
                )
            )
        ).all()
        stalled = [(j.id, "h264" if j.stage == "waiting" else j.stage) for j in jobs]
    queued = []
    for job_id, stage in stalled:
        if [k async for k in redis.scan_iter(match=lock_key(job_id, "*"), count=100)]:
            continue
        enqueue(job_id, stage)
        queued.append(job_id)
    return queued

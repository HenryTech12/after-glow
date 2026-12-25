"""The encoder (spec 7, D-071): runs a processing job's `h264` or `av1` stage, one rendition at a
time, each in the media sandbox, and stores the output in the private media bucket.

- **h264** (queue `video_h264`): poster frames, every audio track (loudness-normalised AAC
  stereo, two bitrates) and the H.264 ladder, the lowest rung also making the scrub-preview
  sprite. Then the master playlist, the title's duration and resolution, and `video_ready_at`:
  the title can be published and played. The job moves to `av1` and is queued again.
- **av1** (queue `video_av1`, low priority): the AV1 ladder, then the master playlist again with
  both codecs. A failure here leaves the title playing on H.264.

Each rendition is a row (`renditions`) with its own status and progress. A run skips renditions
that are done, so a worker that crashed or a stage that failed resumes where it stopped: a
retry makes only what failed. A Redis lock per job and stage keeps a redelivered task from
encoding the same thing twice.
"""

import asyncio
import contextlib
import logging
import math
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
from app.integrations.sandbox import (
    Limits,
    Sandbox,
    SandboxOutputTooLarge,
    SandboxTimeout,
)
from app.integrations.storage import Storage, StorageError
from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Title
from app.modules.uploads.models import MediaAsset, ProcessingJob
from app.modules.video_processing import ffmpeg, hls
from app.modules.video_processing.models import Rendition
from app.modules.video_processing.plan import (
    AUDIO_LOW_MAX_HEIGHT,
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


def encode_seconds_estimate(r: Planned, duration_sec: float, settings: Settings) -> float:
    """Expected encode time of one rendition (no margin): the job's progress weights, and the
    base of its time limit."""
    if r.kind == "posters":
        return POSTER_SECONDS
    if r.kind == "audio":
        return duration_sec * AUDIO_SECONDS_PER_SECOND * 2
    pixels = max(0.15, r.width * r.height / REFERENCE_PIXELS)
    rate = float(Fraction(r.fps)) / 24 if r.fps else 1.0
    cpus = 2 / settings.sandbox_encode_cpus
    if r.codec == "h264":
        speed = X264_SECONDS_PER_SECOND[settings.video_h264_preset]
    else:
        # Each SVT-AV1 preset step is roughly 1.4 times the speed of the one before.
        speed = SVT_PRESET8_SECONDS_PER_SECOND * 1.4 ** (8 - settings.video_av1_preset)
    return duration_sec * speed * pixels * max(0.5, rate) * cpus


def limits_for(r: Planned, source: Source, settings: Settings) -> Limits:
    seconds = (
        settings.sandbox_encode_base_seconds
        + encode_seconds_estimate(r, source.duration_sec, settings)
        * settings.sandbox_encode_time_safety
    )
    # Memory: FFmpeg itself, decoding the source (its frame threads hold full-size frames),
    # and the encoder's lookahead at the output size (SVT-AV1 needs about twice x264's).
    decode = round(384 * source.width * source.height / FULL_HD_PIXELS)
    if r.kind == "video":
        share = r.width * r.height / FULL_HD_PIXELS
        memory = 512 + decode + round(1280 * share * (2 if r.codec == "av1" else 1))
    elif r.kind == "posters":
        memory = 512 + decode * 3  # three windows decoded at once
    else:
        memory = 512 + decode
    memory = min(settings.sandbox_encode_memory_max_mb, memory)
    return Limits(
        seconds=seconds,
        memory=f"{memory}m",
        cpus=str(settings.sandbox_encode_cpus),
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


def lock_key(job_id: str, stage: str) -> str:
    return f"vp:lock:{job_id}:{stage}"


class StageLock:
    def __init__(self, redis: Redis, job_id: str, stage: str) -> None:
        self.redis = redis
        self.key = lock_key(job_id, stage)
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
        run(ffmpeg.video(r, ctx.source, segment, settings, sprite))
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
    """Runs the job's stage; returns the job's stage afterwards, or "busy" when another worker
    holds this stage."""
    if stage not in ("h264", "av1"):
        raise ValueError(f"no encoder stage {stage}")
    lock = StageLock(redis, job_id, stage)
    if not await lock.acquire():
        return "busy"
    try:
        return await _run_locked(
            sessions, storage, sandbox, settings, redis, enqueue, lock, job_id, stage
        )
    finally:
        with contextlib.suppress(Exception):
            await lock.release()


async def _run_locked(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    redis: Redis,
    enqueue: MediaEnqueue,
    lock: StageLock,
    job_id: str,
    stage: str,
) -> str:
    async with sessions() as db:
        job = await db.get(ProcessingJob, job_id, with_for_update=True)
        if job is None:
            return "missing"
        allowed = ("waiting", "h264") if stage == "h264" else ("av1",)
        if job.stage not in allowed:
            return job.stage
        asset = await db.get(MediaAsset, job.asset_id)
        if asset is None or asset.status != "ready" or not asset.probe:
            return job.stage
        source = source_from(asset.probe, asset.duration_sec)
        plan = renditions(source)
        rows = await _ensure_rows(db, job, plan)
        # A rendition left running was cut off (worker crash): it is made again.
        for row in rows:
            if row.stage == stage and row.status in ("running", "failed"):
                row.status, row.progress, row.error = "pending", 0, None
        job.stage = stage
        job.attempts += 1
        job.updated_at = _now()
        prefix = asset.media_prefix or media_prefix(job.title_id, asset.id)
        asset.media_prefix = prefix
        await db.commit()
        ctx = Context(
            job_id=job.id,
            asset_id=asset.id,
            title_id=job.title_id,
            url_key=asset.storage_key,
            size=asset.size,
            prefix=prefix,
            source=source,
        )
    weights = {p.name: encode_seconds_estimate(p, source.duration_sec, settings) for p in plan}
    planned = {p.name: p for p in plan}

    for p in plan:
        if p.stage != stage:
            continue
        async with sessions() as db:
            current = await db.scalar(
                select(Rendition).where(Rendition.job_id == job_id, Rendition.name == p.name)
            )
            if current is None or current.status == "done":
                continue
            row = current
            row.status, row.progress, row.error = "running", 0, None
            row.attempts += 1
            row.started_at, row.finished_at = _now(), None
            row.updated_at = _now()
            await db.commit()
        failed = await _run_rendition(sessions, storage, sandbox, settings, lock, ctx, p, weights)
        if failed:
            async with sessions() as db:
                job = await db.get(ProcessingJob, job_id, with_for_update=True)
                if job is None:
                    return "missing"
                job.stage = "failed"
                job.failed_stage = stage
                job.error = failed
                job.updated_at = _now()
                await record(
                    db,
                    actor=None,
                    action="video.rendition_failed",
                    target_type="title",
                    target_id=job.title_id,
                    details={"job": job.id, "rendition": p.name, "message": failed},
                )
                await db.commit()
            return "failed"

    return await _finish_stage(sessions, storage, redis, enqueue, ctx, planned, weights, stage)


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
        return message

    async with sessions() as db:
        row = await db.scalar(
            select(Rendition).where(Rendition.job_id == ctx.job_id, Rendition.name == p.name)
        )
        if row is None:
            return None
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
        if result.extras:
            asset = await db.get(MediaAsset, ctx.asset_id, with_for_update=True)
            if asset is not None:
                asset.extras = {**asset.extras, **result.extras}
        rows = list(
            (await db.scalars(select(Rendition).where(Rendition.job_id == ctx.job_id))).all()
        )
        job = await db.get(ProcessingJob, ctx.job_id)
        if job is not None:
            job.progress = job_progress(rows, weights)
            job.updated_at = _now()
        await db.commit()
    return None


async def _write_progress(
    sessions: async_sessionmaker[AsyncSession],
    job_id: str,
    name: str,
    value: float,
    weights: dict[str, float],
) -> None:
    async with sessions() as db:
        await db.execute(
            update(Rendition)
            .where(Rendition.job_id == job_id, Rendition.name == name)
            .values(progress=round(value, 4), updated_at=_now())
        )
        rows = list((await db.scalars(select(Rendition).where(Rendition.job_id == job_id))).all())
        await db.execute(
            update(ProcessingJob)
            .where(ProcessingJob.id == job_id)
            .values(progress=job_progress(rows, weights), updated_at=_now())
        )
        await db.commit()


def master_for(rows: list[Rendition]) -> str:
    """The master playlist from the finished renditions: H.264 first, then AV1."""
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
        (r for r in rows if r.kind == "video" and r.status == "done"),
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


async def _finish_stage(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    redis: Redis,
    enqueue: MediaEnqueue,
    ctx: Context,
    planned: dict[str, Planned],
    weights: dict[str, float],
    stage: str,
) -> str:
    async with sessions() as db:
        rows = list(
            (await db.scalars(select(Rendition).where(Rendition.job_id == ctx.job_id))).all()
        )
        master = master_for(rows)
    try:
        await asyncio.to_thread(
            storage.put_media,
            f"{ctx.prefix}/master.m3u8",
            master.encode(),
            CONTENT_TYPES[".m3u8"],
            CACHE_MASTER,
        )
    except StorageError:
        log.warning("storing the master playlist of %s failed", ctx.job_id, exc_info=True)
        async with sessions() as db:
            job = await db.get(ProcessingJob, ctx.job_id, with_for_update=True)
            if job is None:
                return "missing"
            job.stage, job.failed_stage = "failed", stage
            job.error = "Storing the master playlist failed: storage is not answering. Retry."
            job.updated_at = _now()
            await db.commit()
        return "failed"

    async with sessions() as db:
        job = await db.get(ProcessingJob, ctx.job_id, with_for_update=True)
        asset = await db.get(MediaAsset, ctx.asset_id, with_for_update=True)
        if job is None or asset is None:
            return "missing"
        if stage == "h264":
            top = max(
                (r for r in rows if r.kind == "video" and r.stage == "h264" and r.status == "done"),
                key=lambda r: r.height or 0,
            )
            title = await db.get(Title, ctx.title_id, with_for_update=True)
            current = (
                await db.get(MediaAsset, title.media_asset_id)
                if title is not None and title.media_asset_id
                else None
            )
            # A replacement uploaded later wins, whichever finishes first.
            if title is not None and (current is None or current.created_at <= asset.created_at):
                title.duration_sec = round(ctx.source.duration_sec, 3)
                title.runtime_min = max(1, round(ctx.source.duration_sec / 60))
                title.video_width, title.video_height = top.width, top.height
                title.quality = _quality(top.height or 0)
                title.media_asset_id = asset.id
                if title.video_ready_at is None:
                    title.video_ready_at = _now()
            asset.published_at = asset.published_at or _now()
            job.stage = "av1"
            action = "video.h264_published"
        else:
            job.stage = "ready"
            action = "video.av1_added"
        job.progress = 1.0 if stage == "av1" else job_progress(rows, weights)
        job.updated_at = _now()
        await record(
            db,
            actor=None,
            action=action,
            target_type="title",
            target_id=ctx.title_id,
            details={"job": job.id, "master": f"{ctx.prefix}/master.m3u8"},
        )
        await db.commit()
    if stage == "h264":
        await invalidate(redis)
        enqueue(ctx.job_id, "av1")
        return "av1"
    return "ready"


# ---- Recovery ---------------------------------------------------------------------------------


async def recover_stalled(
    sessions: async_sessionmaker[AsyncSession], redis: Redis, enqueue: MediaEnqueue
) -> list[str]:
    """Queues again every encode whose worker went away (no lock, no change for a while): its
    task message was lost with the worker. Runs on the beat schedule."""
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
        if await redis.exists(lock_key(job_id, stage)):
            continue
        enqueue(job_id, stage)
        queued.append(job_id)
    return queued

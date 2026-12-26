"""Auto subtitles at ingest (D-073).

When a job's H.264 stage is first planned, every audio track of the cut gets an auto track:
queued if the speech-to-text engine knows its language and auto drafts are on for it,
skipped (with a note to upload subtitles) if not. Auto drafts are off for the languages in
STT_AUTO_DRAFT_OFF (D-076): an untagged track detected as one of them is skipped once heard.
Each queued track is transcribed by its own task on the `subtitles` queue, in the media
sandbox, beside the encoder rather than in its way: the title is published by
the H.264 ladder alone. A finished transcription is a draft: viewers never see it until
someone reviews it in Studio (router.py). Locks, a queued marker and the stalled-run sweep
work as the encoder's do (D-072).
"""

import asyncio
import contextlib
import logging
import secrets
from datetime import UTC, datetime, timedelta

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.core.retry import retry_conflicts
from app.integrations.sandbox import SandboxError
from app.integrations.storage import Storage
from app.integrations.stt import SpeechToText, Transcript
from app.integrations.stt.languages import WHISPER_LANGUAGE_NAMES, language_key
from app.modules.audit.service import record
from app.modules.subtitles import cues as cue_rules
from app.modules.subtitles.models import SubtitleTrack
from app.modules.uploads.models import MediaAsset, ProcessingJob
from app.modules.video_processing.plan import LANGUAGES, Source, source_from
from app.modules.video_processing.queue import MediaEnqueue

log = logging.getLogger(__name__)

LOCK_SECONDS = 120
QUEUED_SECONDS = 3600
TICK_SECONDS = 3.0
STALE_AFTER = timedelta(minutes=15)
MEGABYTE = 1024 * 1024
# A transcript of less than this share of the track means the audio was cut short.
MIN_AUDIO_SHARE = 0.9

_RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
"""
_RENEW = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end
return 0
"""


def _now() -> datetime:
    return datetime.now(UTC)


def lock_key(track_id: str) -> str:
    return f"stt:lock:{track_id}"


def queued_key(track_id: str) -> str:
    return f"stt:queued:{track_id}"


def language_name(code: str) -> str:
    for _key, (short, name) in LANGUAGES.items():
        if short == code and name:
            return name
    return WHISPER_LANGUAGE_NAMES.get(code, code)


def skip_reason(language: str, drafts_off: frozenset[str]) -> str | None:
    """Why a language gets no auto draft, None when it gets one."""
    if language_key(language) in drafts_off:
        return (
            f"Auto subtitles are off for {language_name(language)}: speech-to-text is not "
            "accurate enough in it yet. Upload subtitles for this language."
        )
    return None


def auto_label(language: str) -> str:
    return f"{language_name(language)} (auto)" if language != "und" else "Auto subtitles"


async def plan_tracks(
    db: AsyncSession,
    job: ProcessingJob,
    asset: MediaAsset,
    source: Source,
    stt: SpeechToText,
    drafts_off: frozenset[str] = frozenset(),
) -> list[str]:
    """Adds an auto track for each audio track of the cut that has none (safe to run again).
    Returns the tracks waiting for a run."""
    existing = {
        t.audio_order: t
        for t in (
            await db.scalars(
                select(SubtitleTrack).where(
                    SubtitleTrack.asset_id == asset.id, SubtitleTrack.origin == "auto"
                )
            )
        ).all()
    }
    waiting = []
    for audio in source.audio:
        track = existing.get(audio.order)
        if track is None:
            code = stt.language_for(audio.language)
            off = skip_reason(audio.language, drafts_off)
            unsupported = (
                None
                if code
                else (
                    f"Speech-to-text does not cover {language_name(audio.language)} yet: "
                    "upload its subtitles instead."
                )
            )
            track = SubtitleTrack(
                id=f"sub_{secrets.token_hex(8)}",
                title_id=job.title_id,
                asset_id=asset.id,
                origin="auto",
                audio_order=audio.order,
                language=audio.language,
                label=auto_label(audio.language),
                status="skipped" if off or unsupported else "queued",
                progress=0,
                attempts=0,
                cue_count=0,
                version=1,
                error=off or unsupported,
            )
            db.add(track)
        if track.status == "queued":
            waiting.append(track.id)
    return waiting


async def start_auto_subtitles(
    sessions: async_sessionmaker[AsyncSession],
    settings: Settings,
    stt: SpeechToText,
    redis: Redis,
    enqueue: MediaEnqueue,
    job_id: str,
) -> list[str]:
    """Plans the auto tracks of a job's cut and queues each that is waiting. Returns them."""
    if not settings.stt_enabled:
        return []

    async def plan() -> list[str]:
        async with sessions() as db:
            job = await db.get(ProcessingJob, job_id, with_for_update=True)
            if job is None:
                return []
            asset = await db.get(MediaAsset, job.asset_id)
            if asset is None or asset.status != "ready" or not asset.probe:
                return []
            source = source_from(asset.probe, asset.duration_sec)
            waiting = await plan_tracks(db, job, asset, source, stt, settings.stt_drafts_off)
            await db.commit()
            return waiting

    waiting = await retry_conflicts(plan, f"planning auto subtitles of {job_id}")
    for track_id in waiting:
        await queue(redis, enqueue, job_id, track_id)
    return waiting


async def queue(redis: Redis, enqueue: MediaEnqueue, job_id: str, track_id: str) -> bool:
    if await redis.set(queued_key(track_id), "1", nx=True, ex=QUEUED_SECONDS):
        enqueue(job_id, f"stt:{track_id}")
        return True
    return False


class TrackLock:
    def __init__(self, redis: Redis, track_id: str) -> None:
        self.redis = redis
        self.key = lock_key(track_id)
        self.token = secrets.token_hex(12)

    async def acquire(self) -> bool:
        return bool(await self.redis.set(self.key, self.token, nx=True, ex=LOCK_SECONDS))

    async def renew(self) -> None:
        await self.redis.eval(_RENEW, 1, self.key, self.token, str(LOCK_SECONDS * 1000))

    async def release(self) -> None:
        await self.redis.eval(_RELEASE, 1, self.key, self.token)


def _audio_index(source: Source, order: int) -> int:
    # The sandbox maps audio as 0:a:{n}: the n-th audio stream, which is the track's order.
    if not any(a.order == order for a in source.audio):
        raise SandboxError("that audio track is not in the file")
    return order


async def run_transcription(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    stt: SpeechToText,
    settings: Settings,
    redis: Redis,
    track_id: str,
) -> str:
    """Transcribes one auto track into a draft. Returns the track's status afterwards; "busy"
    when another worker holds it."""
    lock = TrackLock(redis, track_id)
    if not await lock.acquire():
        return "busy"
    try:
        await redis.delete(queued_key(track_id))

        async def start() -> str | tuple[str, int, int, float, str, str]:
            async with sessions() as db:
                track = await db.get(SubtitleTrack, track_id, with_for_update=True)
                if track is None:
                    return "missing"
                # Running with our lock free: the worker that had it went away.
                if track.status not in ("queued", "running") or track.audio_order is None:
                    return track.status
                asset = await db.get(MediaAsset, track.asset_id)
                if asset is None or not asset.probe:
                    return track.status
                # Queued again (a retry, a reset) in a language whose drafts are off since.
                off = skip_reason(track.language, settings.stt_drafts_off)
                if off:
                    track.status, track.progress, track.error = "skipped", 1.0, off
                    track.updated_at = _now()
                    await db.commit()
                    return "skipped"
                source = source_from(asset.probe, asset.duration_sec)
                track.status, track.progress, track.error = "running", 0, None
                track.attempts += 1
                track.started_at, track.finished_at = _now(), None
                track.updated_at = _now()
                language = stt.language_for(track.language) or "auto"
                index = _audio_index(source, track.audio_order)
                await db.commit()
                return (
                    asset.storage_key,
                    asset.size,
                    index,
                    source.duration_sec,
                    language,
                    track.title_id,
                )

        started = await retry_conflicts(start, f"starting subtitles {track_id}")
        if isinstance(started, str):
            return started
        source_key, size, index, duration, language, title_id = started
        try:
            transcript = await _transcribe(
                sessions,
                storage,
                stt,
                settings,
                lock,
                track_id,
                source_key,
                size,
                index,
                duration,
                language,
            )
        except (SandboxError, cue_rules.CueError) as err:
            message = f"Transcribing failed: {err}"
            log.warning("subtitles %s failed: %s", track_id, err)
            return await _finish(sessions, track_id, title_id, None, message)
        return await _finish(
            sessions, track_id, title_id, transcript, None, settings.stt_drafts_off
        )
    finally:
        with contextlib.suppress(Exception):
            await lock.release()


async def _transcribe(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    stt: SpeechToText,
    settings: Settings,
    lock: TrackLock,
    track_id: str,
    source_key: str,
    size: int,
    index: int,
    duration: float,
    language: str,
) -> Transcript:
    progress = [0.0]

    def report(seconds: float) -> None:
        progress[0] = max(progress[0], min(0.99, seconds / max(duration, 0.1)))

    # The URL outlives the longest run the sandbox allows.
    run_seconds = settings.sandbox_stt_base_seconds + (
        duration * settings.sandbox_stt_seconds_per_audio_second * settings.sandbox_stt_time_safety
    )
    url = storage.read_url(source_key, int(run_seconds) + 600)

    def run() -> Transcript:
        return stt.transcribe(
            url,
            audio_index=index,
            language=language,
            duration_sec=duration,
            max_input_bytes=size * 3 + 256 * MEGABYTE,
            on_progress=report,
        )

    task = asyncio.create_task(asyncio.to_thread(run))
    written = -1.0
    while not task.done():
        await asyncio.wait({task}, timeout=TICK_SECONDS)
        with contextlib.suppress(Exception):
            await lock.renew()
        if progress[0] != written and not task.done():
            written = progress[0]
            await _write_progress(sessions, track_id, written)
    transcript = task.result()
    if transcript.duration < duration * MIN_AUDIO_SHARE - 1:
        raise SandboxError(
            f"the audio track ended early ({transcript.duration:.0f} s of {duration:.0f} s)"
        )
    return transcript


async def _write_progress(
    sessions: async_sessionmaker[AsyncSession], track_id: str, value: float
) -> None:
    async def write() -> None:
        async with sessions() as db:
            track = await db.get(SubtitleTrack, track_id, with_for_update=True)
            if track is None or track.status != "running":
                return
            track.progress = round(value, 4)
            track.updated_at = _now()
            await db.commit()

    await retry_conflicts(write, f"progress of subtitles {track_id}")


async def _finish(
    sessions: async_sessionmaker[AsyncSession],
    track_id: str,
    title_id: str,
    transcript: Transcript | None,
    error: str | None,
    drafts_off: frozenset[str] = frozenset(),
) -> str:
    made = cue_rules.from_transcript(transcript) if transcript else []

    async def finish() -> str:
        async with sessions() as db:
            track = await db.get(SubtitleTrack, track_id, with_for_update=True)
            if track is None:
                return "missing"
            if track.status != "running":
                return track.status
            track.finished_at = track.updated_at = _now()
            if transcript is None:
                track.status, track.error = "failed", error
                await record(
                    db,
                    actor=None,
                    action="subtitles.auto_failed",
                    target_type="title",
                    target_id=title_id,
                    details={"track": track.id, "message": error},
                )
                await db.commit()
                return track.status
            if track.language == "und":
                track.language = transcript.language
                track.label = auto_label(transcript.language)
                off = skip_reason(transcript.language, drafts_off)
                if off:
                    # Heard as a language whose drafts are off: keep nothing of it.
                    track.status, track.progress, track.error = "skipped", 1.0, off
                    track.language_probability = round(transcript.language_probability, 4)
                    await db.commit()
                    return track.status
            track.status, track.progress = "draft", 1.0
            track.cues = [c.as_list() for c in made]
            track.cue_count = len(made)
            track.version += 1
            track.engine = transcript.engine[:96]
            track.language_probability = round(transcript.language_probability, 4)
            track.error = None if made else "No speech was found in this audio track."
            await record(
                db,
                actor=None,
                action="subtitles.auto_draft",
                target_type="title",
                target_id=title_id,
                details={
                    "track": track.id,
                    "language": track.language,
                    "cues": len(made),
                    "engine": track.engine,
                },
            )
            await db.commit()
            return track.status

    return await retry_conflicts(finish, f"finishing subtitles {track_id}")


async def recover_stalled(
    sessions: async_sessionmaker[AsyncSession], redis: Redis, enqueue: MediaEnqueue
) -> list[str]:
    """Queues again every auto track left queued or running with no worker holding it (its
    task message was lost with a worker). Runs on the beat schedule."""
    cutoff = _now() - STALE_AFTER
    async with sessions() as db:
        rows = (
            await db.execute(
                select(SubtitleTrack.id, ProcessingJob.id)
                .join(ProcessingJob, ProcessingJob.asset_id == SubtitleTrack.asset_id)
                .where(
                    SubtitleTrack.status.in_(("queued", "running")),
                    SubtitleTrack.updated_at < cutoff,
                )
            )
        ).all()
    queued = []
    for track_id, job_id in rows:
        if await redis.exists(lock_key(track_id)):
            continue
        await redis.delete(queued_key(track_id))
        if await queue(redis, enqueue, job_id, track_id):
            queued.append(track_id)
    return queued

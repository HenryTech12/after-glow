"""Auto subtitles at ingest (D-073).

With a stand-in engine (no sandbox): tracks planned per audio track when the H.264 stage is,
skipped when the engine has no such language, a draft made from the transcript (language
detected for an untagged track), a failure kept with its reason, audio that ended early refused,
a busy track left to its worker, and stalled runs queued again.

With the real sandbox (REQUIRE_SANDBOX=1 in CI): an English film spoken by espeak-ng is
transcribed by faster-whisper in the sandbox, which has no network, into a draft that says what
was spoken.
"""

import asyncio
import shutil
import subprocess
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.sandbox import Sandbox, SandboxError
from app.integrations.storage import Storage
from app.integrations.stt import Segment, Transcript, Word, speech_to_text
from app.integrations.stt.languages import whisper_language
from app.modules.subtitles import service
from app.modules.subtitles.models import SubtitleTrack
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, Browser
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as base_settings
from tests.test_uploads_check import needs_sandbox, upload_and_check
from tests.test_video_encode import Recorder, run

_ = (editor, queued, base_settings)

SPOKEN = "The ferry leaves at dawn. Nobody on the island knows why the lantern will not stay lit."


@pytest.fixture
def settings(base_settings: Settings) -> Settings:
    return base_settings.model_copy(
        update={
            "video_h264_preset": "veryfast",
            "sandbox_encode_cpus": 2,
            "sandbox_encode_hd_cpus": 2,
            "sandbox_encode_720p_cpus": 2,
            "sandbox_scratch_dir": "/tmp/afterglow-scratch-test",  # noqa: S108
            "stt_model": "tiny",
            "sandbox_stt_cpus": 2,
        }
    )


@pytest.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    e = create_async_engine(TEST_DATABASE_URL)
    yield e
    await e.dispose()


@pytest.fixture
async def redis() -> AsyncIterator[Redis]:
    r = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    yield r
    await r.aclose()


def speech_film(path: Path, seconds: int = 8, second_language: str = "ibo") -> bytes:
    """A small film: English speech (espeak-ng) on audio track 0, a tone on track 1."""
    if shutil.which("espeak-ng") is None:
        pytest.skip("espeak-ng is not installed")
    wav = path.with_suffix(".wav")
    subprocess.run(  # noqa: S603
        ["espeak-ng", "-v", "en-gb", "-s", "150", "-w", str(wav), SPOKEN],  # noqa: S607
        check=True,
    )
    subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25",
            "-i", str(wav),
            "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000",
            "-filter_complex", f"[1:a]apad=whole_dur={seconds},aresample=48000[s]",
            "-map", "0:v", "-map", "[s]", "-map", "2:a",
            "-t", str(seconds),
            "-metadata:s:a:0", "language=eng",
            "-metadata:s:a:1", f"language={second_language}",
            "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
            str(path),
        ],
        check=True,
    )  # fmt: skip
    return path.read_bytes()


class StandIn:
    """An engine that answers as told, recording what it was asked."""

    name = "stand_in"

    def __init__(self, answer: Callable[[int, str, float], Transcript]) -> None:
        self.answer = answer
        self.asked: list[tuple[int, str]] = []

    def language_for(self, tag: str | None) -> str | None:
        return whisper_language(tag)

    def transcribe(
        self,
        url: str,
        *,
        audio_index: int,
        language: str,
        duration_sec: float,
        max_input_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> Transcript:
        assert url.startswith("http")
        self.asked.append((audio_index, language))
        if on_progress:
            on_progress(duration_sec / 2)
        return self.answer(audio_index, language, duration_sec)


def spoken(language: str = "en", covered: float = 1.0) -> Callable[[int, str, float], Transcript]:
    def answer(_index: int, _language: str, duration: float) -> Transcript:
        words = tuple(
            Word(0.5 + i * 0.4, 0.8 + i * 0.4, " " + w, 0.9) for i, w in enumerate(SPOKEN.split())
        )
        return Transcript(
            language,
            0.93,
            duration * covered,
            "faster-whisper tiny@rev",
            (Segment(words[0].start, words[-1].end, SPOKEN, words),),
        )

    return answer


def failing(_index: int, _language: str, _duration: float) -> Transcript:
    raise SandboxError("the sandbox ran out of memory")


async def planned(
    editor: Browser, settings: Settings, engine: AsyncEngine, redis: Redis, data: bytes, **kw: Any
) -> tuple[str, Recorder, list[SubtitleTrack]]:
    stage, _row, job = await upload_and_check(editor, settings, data, **kw)
    assert stage == "waiting", stage
    queue = Recorder()
    assert await run(engine, settings, redis, job["id"], "h264", enqueue=queue) == "av1"
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        tracks = list(
            (
                await db.scalars(
                    select(SubtitleTrack)
                    .where(SubtitleTrack.title_id == job["title_id"])
                    .order_by(SubtitleTrack.audio_order)
                )
            ).all()
        )
    return job["id"], queue, tracks


async def transcribe(
    engine: AsyncEngine, settings: Settings, redis: Redis, stt: Any, track_id: str
) -> SubtitleTrack:
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    await service.run_transcription(sessions, Storage(settings), stt, settings, redis, track_id)
    async with sessions() as db:
        track = await db.get(SubtitleTrack, track_id)
        assert track is not None
        return track


async def audit(engine: AsyncEngine) -> list[str]:
    async with engine.connect() as conn:
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT action FROM audit_logs WHERE action LIKE 'subtitles.%' "
                        "ORDER BY created_at"
                    )
                )
            ).scalars()
        )


@needs_sandbox
async def test_tracks_are_planned_with_the_stage_and_a_draft_is_made(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = speech_film(tmp_path / "film.mp4")
    job_id, queue, tracks = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=8
    )
    english, igbo = tracks
    assert (english.language, english.status, english.label) == ("en", "queued", "English (auto)")
    # Whisper has no Igbo: the track is skipped, with a note saying what to do instead.
    assert igbo.status == "skipped"
    assert igbo.error == "Speech-to-text does not cover Igbo yet: upload its subtitles instead."
    # Only the English track is queued, once, on the subtitles worker.
    assert queue.transcriptions == [english.id]
    # Planning again (the AV1 stage) adds nothing and queues nothing new.
    assert await run(engine, settings, redis, job_id, "av1", enqueue=queue) == "ready"
    assert queue.transcriptions == [english.id]

    stt = StandIn(spoken())
    done = await transcribe(engine, settings, redis, stt, english.id)
    assert stt.asked == [(0, "en")]
    assert done.status == "draft"
    assert done.progress == 1.0
    assert done.engine == "faster-whisper tiny@rev"
    assert done.cue_count == len(done.cues or []) >= 2
    assert "ferry leaves at dawn." in done.cues[0][2]  # type: ignore[index]
    assert done.version == 2
    # A draft is not run again.
    assert (
        await service.run_transcription(
            async_sessionmaker(engine), Storage(settings), stt, settings, redis, english.id
        )
        == "draft"
    )
    assert await audit(engine) == ["subtitles.auto_draft"]


@needs_sandbox
async def test_failures_early_endings_and_detected_languages(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    # Track 1 untagged: the engine is asked to detect its language.
    data = speech_film(tmp_path / "film.mp4", second_language="und")
    _job, queue, (first, second) = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=8
    )
    assert second.label == "Auto subtitles"
    assert sorted(queue.transcriptions) == sorted([first.id, second.id])

    failed = await transcribe(engine, settings, redis, StandIn(failing), first.id)
    assert failed.status == "failed"
    assert failed.error == "Transcribing failed: the sandbox ran out of memory"
    assert failed.attempts == 1

    stt = StandIn(spoken("fr"))
    detected = await transcribe(engine, settings, redis, stt, second.id)
    assert stt.asked == [(1, "auto")]
    assert (detected.status, detected.language, detected.label) == ("draft", "fr", "French (auto)")

    # Audio that stops well short of the track is a failed run, not a short draft.
    await reset_track(engine, first.id)
    short = await transcribe(engine, settings, redis, StandIn(spoken(covered=0.5)), first.id)
    assert short.status == "failed"
    assert short.error is not None and "ended early" in short.error
    assert await audit(engine) == [
        "subtitles.auto_failed",
        "subtitles.auto_draft",
        "subtitles.auto_failed",
    ]


@needs_sandbox
async def test_languages_with_auto_drafts_off(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    # Yorùbá and Hausa get no auto draft by default (D-076): a tagged track is skipped when
    # planned, with the way forward; English and Pidgin are drafted.
    assert settings.stt_drafts_off == {"yo", "ha"}
    data = speech_film(tmp_path / "film.mp4", second_language="yor")
    _job, queue, (english, yoruba) = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=8
    )
    assert english.status == "queued"
    assert yoruba.status == "skipped"
    assert yoruba.error == (
        "Auto subtitles are off for Yorùbá: speech-to-text is not accurate enough in it yet. "
        "Upload subtitles for this language."
    )
    assert queue.transcriptions == [english.id]
    # Queued again anyway (a retry, or the setting changed after planning): still skipped at
    # the start of the run, without transcribing.
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE subtitle_tracks SET status = 'queued', error = NULL WHERE id = :id"),
            {"id": yoruba.id},
        )
    again = await transcribe(engine, settings, redis, StandIn(spoken("yo")), yoruba.id)
    assert (again.status, again.cue_count, again.attempts) == ("skipped", 0, yoruba.attempts)
    assert again.error is not None and again.error.startswith("Auto subtitles are off for")


@needs_sandbox
async def test_an_untagged_track_heard_as_an_off_language_is_skipped(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = speech_film(tmp_path / "film.mp4", second_language="und")
    _job, _queue, (_first, second) = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=8
    )
    heard = await transcribe(engine, settings, redis, StandIn(spoken("ha")), second.id)
    assert (heard.status, heard.language, heard.cue_count, heard.cues) == ("skipped", "ha", 0, None)
    assert heard.error is not None and heard.error.startswith("Auto subtitles are off for Hausa")
    # Nothing of it was kept, so nothing is audited as a draft.
    assert "subtitles.auto_draft" not in await audit(engine)


@needs_sandbox
async def test_auto_drafts_can_be_turned_on_for_a_language(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    on = settings.model_copy(update={"stt_auto_draft_off": "ha"})
    data = speech_film(tmp_path / "film.mp4", second_language="yor")
    _job, queue, (english, yoruba) = await planned(
        editor, on, engine, redis, data, width=640, height=360, duration_sec=8
    )
    assert (english.status, yoruba.status, yoruba.label) == ("queued", "queued", "Yorùbá (auto)")
    assert sorted(queue.transcriptions) == sorted([english.id, yoruba.id])


async def reset_track(engine: AsyncEngine, track_id: str, **values: Any) -> None:
    sessions = async_sessionmaker(engine)
    async with sessions() as db:
        await db.execute(
            update(SubtitleTrack)
            .where(SubtitleTrack.id == track_id)
            .values(status="queued", progress=0, error=None, **values)
        )
        await db.commit()


@needs_sandbox
async def test_a_busy_track_and_stalled_runs(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = speech_film(tmp_path / "film.mp4", seconds=4)
    job_id, _queue, (english, _igbo) = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=4
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    lock = service.TrackLock(redis, english.id)
    assert await lock.acquire()
    stt = StandIn(spoken())
    assert (
        await service.run_transcription(
            sessions, Storage(settings), stt, settings, redis, english.id
        )
        == "busy"
    )
    assert stt.asked == []
    # Left queued with no worker: queued again once stale, unless a worker holds it.
    await reset_track(engine, english.id, updated_at=datetime.now(UTC) - timedelta(hours=1))
    queue = Recorder()
    assert await service.recover_stalled(sessions, redis, queue) == []
    await lock.release()
    assert await service.recover_stalled(sessions, redis, queue) == [english.id]
    assert queue.calls == [(job_id, f"stt:{english.id}")]
    # Queued once: a second sweep before it runs does not queue it twice.
    await reset_track(engine, english.id, updated_at=datetime.now(UTC) - timedelta(hours=1))
    await redis.set(service.queued_key(english.id), "1")
    assert await service.recover_stalled(sessions, redis, queue) == [english.id]
    assert len(queue.calls) == 2
    # Turned off, nothing is planned.
    off = settings.model_copy(update={"stt_enabled": False})
    assert await service.start_auto_subtitles(sessions, off, stt, redis, Recorder(), job_id) == []


@needs_sandbox
async def test_whisper_transcribes_english_speech_in_the_sandbox(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = speech_film(tmp_path / "film.mp4")
    _job, _queue, (english, _igbo) = await planned(
        editor, settings, engine, redis, data, width=640, height=360, duration_sec=8
    )
    stt = speech_to_text(settings, Sandbox(settings))
    done = await transcribe(engine, settings, redis, stt, english.id)
    assert done.status == "draft", done.error
    assert done.engine is not None and done.engine.startswith("faster-whisper tiny@")
    # The pinned revision of whisper-models.lock is what ran.
    lock = (Path(__file__).parents[2] / "infra/sandbox/whisper-models.lock").read_text()
    assert done.engine.split("@")[1] in lock
    said = " ".join(c[2] for c in done.cues or []).lower()
    # The tiny model (CI) mishears a word or two of synthetic speech, and which one varies with
    # the runner's CPU (one heard "will not tell it" for "will stay lit"): at least four of these
    # five must come through.
    keys = ("dawn", "nobody", "island", "lantern", "stay lit")
    heard = [k for k in keys if k in said]
    assert len(heard) >= 4, (heard, said)
    # Cue timings sit inside the speech, in order.
    starts = [c[0] for c in done.cues or []]
    assert starts == sorted(starts) and 0 <= starts[0] < 3


@needs_sandbox
async def test_transcription_cannot_reach_the_network(settings: Settings) -> None:
    """The sandbox has no network, so the model cannot be fetched at run time: it is in the
    image. Asking for a model that is not baked in fails without trying to download it."""
    stt = speech_to_text(settings.model_copy(update={"stt_model": "large-v3"}), Sandbox(settings))
    with pytest.raises(SandboxError, match="not in this image"):
        await asyncio.to_thread(
            stt.transcribe,
            "http://127.0.0.1:9/missing.mp4",
            audio_index=0,
            language="en",
            duration_sec=5,
            max_input_bytes=1024,
        )

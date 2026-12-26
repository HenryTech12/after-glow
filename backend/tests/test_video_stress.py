"""Many renditions of several jobs finishing at the same moment (D-072), with each job's auto
subtitles (D-073) planned and finished among them: every transaction takes its locks in one
order, so Postgres never has to break a deadlock.

The upload, the probe, Postgres, Redis and object storage are real; only the FFmpeg run is
replaced by an instant stand-in, so dozens of renditions start, report progress and finish
within milliseconds of each other. Every job is encoded again in each round (STRESS_ROUNDS,
3 by default; CI runs a longer pass of its own). A round passes only if no transaction met a
lock conflict (the retry logs each one) and Postgres counted no deadlock."""

import asyncio
import logging
import os
import random
import time
from collections.abc import AsyncIterator, Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.subtitles import service as subtitles
from app.modules.video_processing import hls, service
from app.modules.video_processing.plan import Rendition as Planned
from tests.conftest import TEST_DATABASE_URL, Browser
from tests.test_subtitles_pipeline import StandIn, spoken
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as base_settings
from tests.test_uploads_check import needs_sandbox, upload_and_check
from tests.test_video_encode import job_stage, make_film, run
from tests.test_video_encode import redis as redis
from tests.test_video_encode import settings as settings

pytestmark = needs_sandbox
_ = base_settings

JOBS = 4
ROUNDS = int(os.environ.get("STRESS_ROUNDS", "3"))


@pytest.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    # Enough connections for every rendition at once: none waits for the pool.
    e = create_async_engine(TEST_DATABASE_URL, pool_size=60, max_overflow=0)
    yield e
    await e.dispose()


def _stats(name: str, kbps: int) -> hls.MediaStats:
    return hls.MediaStats(
        playlist=name,
        init="init.mp4",
        segments=2,
        duration_sec=4.0,
        bytes=kbps * 500,
        avg_kbps=kbps,
        peak_kbps=kbps + kbps // 4,
    )


def instant_run(
    ctx: service.Context,
    r: Planned,
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    report: Callable[[float], None],
) -> service.Result:
    """Stands in for the sandbox run: reports progress for a few ticks, then returns what a
    real run returns for that kind of rendition (posters and the sprite rung write extras to
    the asset, like a real run)."""
    for step in range(1, 4):
        time.sleep(random.uniform(0.01, 0.04))  # noqa: S311 (test timing)
        report(step / 4)
    folder = f"{ctx.prefix}/{r.name}"
    if r.kind == "posters":
        keys = [f"{folder}/poster_1.jpg"]
        return service.Result(bytes=1000, details={"keys": keys}, extras={"posters": keys})
    if r.kind == "audio":
        low, high = _stats("lo.m3u8", 64), _stats("hi.m3u8", 128)
        return service.Result(
            bytes=high.bytes,
            details={"low": service._stats_dict(low), "high": service._stats_dict(high)},
            stats=high,
            codec_string=hls.AAC_LC,
        )
    stats = _stats("index.m3u8", 200 * (r.height or 240) // 240)
    codec = "avc1.4d401e" if r.codec == "h264" else "av01.0.05M.08"
    extras = {"thumbnails": f"{folder}/thumbnails.vtt"} if r.sprite else None
    return service.Result(
        bytes=stats.bytes,
        details={"playlist": stats.playlist, "init": stats.init},
        stats=stats,
        codec_string=codec,
        extras=extras,
    )


async def deadlocks(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        return int(
            (
                await conn.execute(
                    text(
                        "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"
                    )
                )
            ).scalar_one()
        )


async def reset(engine: AsyncEngine, redis: Redis, job_ids: list[str]) -> None:
    """Every job back to the start of its H.264 stage, as if just uploaded."""
    async with engine.begin() as conn:
        ids = {"ids": job_ids}
        await conn.execute(
            text(
                "UPDATE renditions SET status = 'pending', progress = 0, error = NULL "
                "WHERE job_id = ANY(:ids)"
            ),
            ids,
        )
        await conn.execute(
            text(
                "UPDATE processing_jobs SET stage = 'h264', progress = 0, error = NULL, "
                "failed_stage = NULL WHERE id = ANY(:ids)"
            ),
            ids,
        )
        await conn.execute(
            text(
                "UPDATE media_assets SET extras = '{}', published_at = NULL WHERE id IN "
                "(SELECT asset_id FROM processing_jobs WHERE id = ANY(:ids))"
            ),
            ids,
        )
        await conn.execute(
            text(
                "UPDATE subtitle_tracks SET status = 'queued', progress = 0, cues = NULL, "
                "cue_count = 0 WHERE asset_id IN "
                "(SELECT asset_id FROM processing_jobs WHERE id = ANY(:ids))"
            ),
            ids,
        )
    for job_id in job_ids:
        async for key in redis.scan_iter(match=f"vp:*:{job_id}:*"):
            await redis.delete(key)
    async for key in redis.scan_iter(match="stt:*"):
        await redis.delete(key)


class SlowStandIn(StandIn):
    """Answers after a moment, so transcriptions finish among the renditions."""

    def transcribe(self, url: str, **kw: Any) -> Any:
        time.sleep(random.uniform(0.0, 0.05))  # noqa: S311
        return super().transcribe(url, **kw)


async def transcribe_all(engine: AsyncEngine, settings: Settings, redis: Redis, want: int) -> int:
    """Waits for the jobs' auto tracks to be planned, then transcribes them all at once."""
    stt = SlowStandIn(spoken())
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    for _ in range(2000):
        async with engine.connect() as conn:
            ids = list(
                (
                    await conn.execute(
                        text("SELECT id FROM subtitle_tracks WHERE status = 'queued'")
                    )
                ).scalars()
            )
        if len(ids) >= want:
            break
        await asyncio.sleep(0.005)
    done = await asyncio.gather(
        *(
            subtitles.run_transcription(sessions, Storage(settings), stt, settings, redis, i)
            for i in ids
        )
    )
    return sum(1 for d in done if d == "draft")


async def count_skipped(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        found = await conn.scalar(
            text("SELECT count(*) FROM subtitle_tracks WHERE status = 'skipped'")
        )
    return int(found or 0)


async def test_many_renditions_finishing_at_once_never_deadlock(
    editor: Browser,
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Four uploads of one title (its row is shared by every job), 720p: posters, two audio
    # tracks and four H.264 rungs each, then four AV1 rungs.
    job_ids = []
    for i in range(JOBS):
        data = make_film(tmp_path / f"film{i}.mp4", seconds=2 + i, size="1280x720")
        stage, _row, job = await upload_and_check(editor, settings, data)
        assert stage == "waiting", stage
        job_ids.append(job["id"])
    monkeypatch.setattr(service, "_run_sync", instant_run)
    monkeypatch.setattr(service, "TICK_SECONDS", 0.005)
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=64))
    caplog.set_level(logging.WARNING, logger="app.core.retry")
    before = await deadlocks(engine)

    for round_ in range(ROUNDS):
        if round_:
            await reset(engine, redis, job_ids)
        skipped_before = await count_skipped(engine)
        *h264, drafts = await asyncio.gather(
            *(run(engine, settings, redis, j, "h264") for j in job_ids),
            transcribe_all(engine, settings, redis, JOBS),
        )
        assert h264 == ["av1"] * JOBS, (round_, h264)
        # Two audio tracks per film: English is drafted; Yorùbá, with auto drafts off for it
        # (D-076), is skipped when planned and never queued.
        assert drafts == JOBS, (round_, drafts)
        assert await count_skipped(engine) - skipped_before == JOBS, round_
        av1 = await asyncio.gather(*(run(engine, settings, redis, j, "av1") for j in job_ids))
        assert av1 == ["ready"] * JOBS, (round_, av1)
        for job_id in job_ids:
            assert await job_stage(engine, job_id) == "ready"
        conflicts = [r.getMessage() for r in caplog.records if "lock conflict" in r.getMessage()]
        assert conflicts == [], (round_, conflicts)

    async with engine.connect() as conn:
        published: Any = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM media_assets WHERE published_at IS NOT NULL AND "
                    "extras ? 'master_sha256' AND id IN "
                    "(SELECT asset_id FROM processing_jobs WHERE id = ANY(:ids))"
                ),
                {"ids": job_ids},
            )
        ).scalar_one()
    assert published == JOBS
    # Postgres counts a deadlock in the session that lost it, and reports it when that session
    # ends: close every connection first.
    await engine.dispose()
    await asyncio.sleep(1)
    assert await deadlocks(engine) == before

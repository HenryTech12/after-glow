"""Auto subtitles (D-073): `subtitles.transcribe` turns one audio track into a draft, on the
`subtitles` queue, on workers that can run the media sandbox; `subtitles.recover` queues again
the runs whose worker went away."""

import asyncio

from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.integrations.stt import speech_to_text
from app.modules.subtitles import service
from app.modules.video_processing.queue import celery_enqueue
from app.workers.celery_app import celery_app


async def _transcribe(track_id: str) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        return await service.run_transcription(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            speech_to_text(settings, Sandbox(settings)),
            settings,
            redis,
            track_id,
        )
    finally:
        await redis.aclose()
        await engine.dispose()


async def _recover() -> list[str]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        return await service.recover_stalled(
            async_sessionmaker(engine, expire_on_commit=False), redis, celery_enqueue
        )
    finally:
        await redis.aclose()
        await engine.dispose()


@celery_app.task(
    name="subtitles.transcribe",
    acks_late=True,
    reject_on_worker_lost=True,
    # The sandbox holds each run to its own time limit; this is the outer bound.
    time_limit=60 * 60 * 24,
    autoretry_for=(RedisError,),
    retry_backoff=True,
    max_retries=10,
)
def transcribe(track_id: str) -> str:
    """Transcribes one audio track. A copy of a task already running elsewhere ("busy") is
    dropped: the worker holding it finishes it."""
    return asyncio.run(_transcribe(track_id))


@celery_app.task(name="subtitles.recover", acks_late=True)
def recover_stalled() -> list[str]:
    return asyncio.run(_recover())

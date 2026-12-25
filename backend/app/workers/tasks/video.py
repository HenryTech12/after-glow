"""The encoder (D-071): a processing job's `h264` stage on the `video_h264` queue and its `av1`
stage on the low-priority `video_av1` queue, on workers that can run the media sandbox."""

import asyncio
from typing import Any

from celery import Task
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.video_processing import service
from app.modules.video_processing.queue import celery_enqueue
from app.workers.celery_app import celery_app

# A redelivered task waits this long for the worker already running the stage.
BUSY_RETRY_SECONDS = 60


async def _encode(job_id: str, stage: str) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        return await service.run_stage(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            settings,
            redis,
            celery_enqueue,
            job_id,
            stage,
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
    name="video.encode",
    bind=True,
    acks_late=True,
    reject_on_worker_lost=True,
    # Each rendition has its own time limit in the sandbox; a whole stage of a long film can
    # run for hours.
    time_limit=60 * 60 * 24,
    autoretry_for=(RedisError,),
    retry_backoff=True,
    max_retries=10,
)
def encode(self: Task[Any, Any], job_id: str, stage: str) -> str:
    result = asyncio.run(_encode(job_id, stage))
    if result == "busy":
        raise self.retry(countdown=BUSY_RETRY_SECONDS, max_retries=None)
    return result


@celery_app.task(name="video.recover", acks_late=True)
def recover_stalled() -> list[str]:
    return asyncio.run(_recover())

"""The encoder (D-071, D-072). `video.encode` plans a job's stage and queues its renditions
(quick, queue `default`); `video.rendition` makes one, on `video_h264`, `video_h264_hd` or the
low-priority `video_av1`, on workers that can run the media sandbox."""

import asyncio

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


async def _run(job_id: str, what: str, rendition: bool) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    run = service.run_rendition if rendition else service.run_stage
    try:
        return await run(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            settings,
            redis,
            celery_enqueue,
            job_id,
            what,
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
    acks_late=True,
    autoretry_for=(RedisError,),
    retry_backoff=True,
    max_retries=10,
)
def encode(job_id: str, stage: str) -> str:
    """Plans the stage and queues its renditions."""
    return asyncio.run(_run(job_id, stage, rendition=False))


@celery_app.task(
    name="video.rendition",
    acks_late=True,
    reject_on_worker_lost=True,
    # The sandbox holds each run to its own time limit; this is the outer bound.
    time_limit=60 * 60 * 24,
    autoretry_for=(RedisError,),
    retry_backoff=True,
    max_retries=10,
)
def rendition(job_id: str, name: str) -> str:
    """Makes one rendition. A copy of a task already running elsewhere ("busy") is dropped:
    the worker holding it finishes it."""
    return asyncio.run(_run(job_id, name, rendition=True))


@celery_app.task(name="video.recover", acks_late=True)
def recover_stalled() -> list[str]:
    return asyncio.run(_recover())

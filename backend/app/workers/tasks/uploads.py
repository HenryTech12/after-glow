"""Upload checks (D-070): the media sandbox probe, on the `media_check` queue (workers that can
run the sandbox container), and the hourly end of unfinished uploads."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.uploads import service
from app.modules.video_processing.queue import celery_enqueue
from app.workers.celery_app import celery_app


async def _check(job_id: str) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await service.check_upload(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            settings,
            job_id,
            celery_enqueue,
        )
    finally:
        await engine.dispose()


async def _expire() -> int:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await service.expire_uploads(
            async_sessionmaker(engine, expire_on_commit=False), Storage(settings)
        )
    finally:
        await engine.dispose()


@celery_app.task(name="uploads.check", acks_late=True, time_limit=60 * 10)
def check_upload(job_id: str) -> str:
    return asyncio.run(_check(job_id))


@celery_app.task(name="uploads.expire", acks_late=True)
def expire_uploads() -> int:
    return asyncio.run(_expire())

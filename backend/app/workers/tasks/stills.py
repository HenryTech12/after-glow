"""Episode stills (D-104): converting a chosen frame or an uploaded picture in the media
sandbox, on the `media_check` queue (workers that can run the sandbox container)."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.catalogue import stills
from app.workers.celery_app import celery_app


async def _make(episode_id: str, request: str) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        return await stills.make_still(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            redis,
            episode_id,
            request,
        )
    finally:
        await redis.aclose()
        await engine.dispose()


@celery_app.task(
    name="stills.make",
    acks_late=True,
    time_limit=60 * 5,
    autoretry_for=(OSError,),
    retry_backoff=True,
    max_retries=3,
)
def make_still(episode_id: str, request: str) -> str:
    return asyncio.run(_make(episode_id, request))

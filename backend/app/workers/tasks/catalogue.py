"""Catalogue housekeeping on the beat schedule (every minute): app.modules.catalogue.schedule."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.modules.catalogue.schedule import tick
from app.workers.celery_app import celery_app

TICK_INTERVAL_SECONDS = 60


async def _run() -> dict[str, int]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        return await tick(async_sessionmaker(engine, expire_on_commit=False), redis)
    finally:
        await redis.aclose()
        await engine.dispose()


@celery_app.task(name="catalogue.tick", acks_late=True)
def catalogue_tick() -> dict[str, int]:
    return asyncio.run(_run())

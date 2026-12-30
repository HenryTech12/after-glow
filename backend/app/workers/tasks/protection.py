"""Producer trust upkeep (D-122, D-126): once a day, the YouTube search for suspected copies and
forgetting watermark codes past WATERMARK_RETENTION_DAYS. "Run now" in the Studio queues the
search alone."""

import asyncio
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.integrations.youtube import youtube_from_settings
from app.modules.protection import monitor, watermark
from app.workers.celery_app import celery_app


async def _run(purge: bool) -> dict[str, Any]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    at = datetime.now(UTC)
    try:
        async with (
            httpx.AsyncClient(timeout=20) as http,
            async_sessionmaker(engine, expire_on_commit=False)() as db,
        ):
            out: dict[str, Any] = {}
            if purge:
                out["codes_forgotten"] = await watermark.purge(
                    db, at, settings.watermark_retention_days
                )
            out["monitor"] = await monitor.run(
                db, redis, settings, youtube_from_settings(settings, http), at
            )
            return out
    finally:
        await redis.aclose()
        await engine.dispose()


@celery_app.task(name="protection.daily", acks_late=True)
def protection_daily() -> dict[str, Any]:
    return asyncio.run(_run(purge=True))


@celery_app.task(name="protection.youtube_monitor", acks_late=True)
def youtube_monitor() -> dict[str, Any]:
    return asyncio.run(_run(purge=False))

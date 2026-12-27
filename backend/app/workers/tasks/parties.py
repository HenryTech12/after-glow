"""Watch party housekeeping on the beat schedule (every minute): reminders 10 minutes ahead,
"party is live" notices, parties past their time, and rooms everyone has left
(app.modules.parties.service.tick)."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.modules.email.service import celery_enqueue
from app.modules.parties.service import tick
from app.workers.celery_app import celery_app


async def _run() -> dict[str, int]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis = create_redis(settings)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            return await tick(db, redis, settings, celery_enqueue)
    finally:
        await redis.aclose()
        await engine.dispose()


@celery_app.task(name="parties.tick", acks_late=True)
def parties_tick() -> dict[str, int]:
    return asyncio.run(_run())

"""Account housekeeping on the beat schedule (hourly): see app.modules.users.purge."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.modules.users.purge import purge
from app.workers.celery_app import celery_app

PURGE_INTERVAL_SECONDS = 60 * 60


async def _run() -> dict[str, int]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await purge(async_sessionmaker(engine, expire_on_commit=False), settings)
    finally:
        await engine.dispose()


@celery_app.task(name="accounts.purge", acks_late=True)
def purge_accounts() -> dict[str, int]:
    return asyncio.run(_run())

"""Billing upkeep (D-109): ends Premium whose paid time and grace are over, hourly."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.modules.billing import service
from app.workers.celery_app import celery_app


async def _expire() -> int:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            return await service.expire(db, settings)
    finally:
        await engine.dispose()


@celery_app.task(name="billing.expire")
def expire_subscriptions() -> int:
    return asyncio.run(_expire())

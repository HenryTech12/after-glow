"""Film request arrivals on the beat schedule (every minute, D-092): requests whose linked title
is now watchable for them are marked arrived and their requesters notified once
(app.modules.requests.service.arrivals)."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.modules.email.service import celery_enqueue
from app.modules.requests.service import arrivals
from app.workers.celery_app import celery_app


async def run_arrivals() -> dict[str, int]:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            return {"arrived": await arrivals(db, settings, celery_enqueue)}
    finally:
        await engine.dispose()


@celery_app.task(name="requests.tick", acks_late=True)
def requests_tick() -> dict[str, int]:
    return asyncio.run(run_arrivals())

"""Web push delivery task (D-145), on the notifications queue. A push service that is down is
retried with backoff for about an hour; after that the notice is still in the bell."""

import asyncio
import logging
from typing import Any

from celery import Task
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.push import PushUnavailable, sender_from_settings
from app.modules.notifications.push import deliver
from app.workers.celery_app import celery_app

logger = logging.getLogger("afterglow.push")
MAX_RETRIES = 6


async def _attempt(payload: dict[str, Any]) -> dict[str, int]:
    settings = get_settings()
    sender = sender_from_settings(settings)
    if sender is None:
        return {"sent": 0, "skipped": 0, "gone": 0, "failed": 0}
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await deliver(
            payload, sender=sender, sessionmaker=async_sessionmaker(engine, expire_on_commit=False)
        )
    finally:
        await engine.dispose()


@celery_app.task(name="push.send", bind=True, acks_late=True, max_retries=MAX_RETRIES)
def send_push(self: Task[Any, Any], payload: dict[str, Any]) -> dict[str, int]:
    try:
        return asyncio.run(_attempt(payload))
    except PushUnavailable:
        if self.request.retries >= MAX_RETRIES:
            logger.warning("push_gave_up")
            return {"sent": 0, "skipped": 0, "gone": 0, "failed": 1}
        raise self.retry(countdown=min(30 * 2**self.request.retries, 30 * 60)) from None

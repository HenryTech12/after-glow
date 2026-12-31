"""Email delivery task (D-063). Queues email_security > email_party > email_bulk, drained in
that order by the worker (Redis transport, queue_order_strategy=priority)."""

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

from celery import Task
from redis import Redis
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.email import provider_from_settings
from app.modules.email import digest, quota
from app.modules.email.service import Outcome, deliver
from app.workers.celery_app import celery_app

logger = logging.getLogger("afterglow.email")

# Security email retries until its link expires (it is never dropped while useful); the others
# give up after about a day of backoff.
MAX_RETRIES = {"security": 1000, "party": 12, "bulk": 12}


async def _attempt(payload: dict[str, Any]) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    redis: Redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        return await deliver(
            payload,
            settings=settings,
            redis=redis,
            provider=provider_from_settings(settings),
            sessionmaker=async_sessionmaker(engine, expire_on_commit=False),
        )
    finally:
        redis.close()
        await engine.dispose()


@celery_app.task(name="email.send", bind=True, acks_late=True, max_retries=None)
def send_email(self: Task[Any, Any], payload: dict[str, Any]) -> str:
    outcome = asyncio.run(_attempt(payload))
    priority = payload["priority"]
    if outcome == Outcome.HELD:
        eta = quota.next_day_start(datetime.now(UTC))
        send_email.apply_async(kwargs={"payload": payload}, queue=quota.QUEUE[priority], eta=eta)
    elif outcome == Outcome.RETRY:
        if self.request.retries >= MAX_RETRIES[priority]:
            logger.error("email_gave_up", extra={"priority": priority})
            return Outcome.FAILED
        delay = min(60 * 2**self.request.retries, 60 * 60)
        raise self.retry(countdown=delay, max_retries=MAX_RETRIES[priority])
    return outcome


async def _digests() -> dict[str, int]:
    from app.modules.email.service import celery_enqueue

    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await digest.run(
            async_sessionmaker(engine, expire_on_commit=False), settings, celery_enqueue
        )
    finally:
        await engine.dispose()


@celery_app.task(name="email.digest")
def send_digests() -> dict[str, int]:
    return asyncio.run(_digests())

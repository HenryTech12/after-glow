"""Queues email (requests) and delivers it (workers), with priorities and the daily cap."""

import logging
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import anyio
from redis import Redis
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.integrations.email import (
    EmailProvider,
    OutgoingEmail,
    ProviderRejected,
    ProviderUnavailable,
)
from app.modules.email import quota
from app.modules.email.models import EmailEvent
from app.modules.email.templates import render

logger = logging.getLogger("afterglow.email")

Enqueue = Callable[[dict[str, Any], str], None]


def celery_enqueue(payload: dict[str, Any], queue: str) -> None:
    from app.workers.tasks.email import send_email

    send_email.apply_async(kwargs={"payload": payload}, queue=queue)


async def queue_email(
    session: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    to: str,
    name: str,
    template: str,
    priority: quota.Priority,
    context: dict[str, str],
    expires_at: datetime | None = None,
    enqueue: Enqueue = celery_enqueue,
) -> uuid.UUID:
    """Records the email and hands it to its priority queue. Commits the session: call it once
    the caller's own changes are ready to commit."""
    event = EmailEvent(user_id=user_id, template=template, priority=priority, status="queued")
    session.add(event)
    await session.commit()
    payload = {
        "event_id": str(event.id),
        "to": to,
        "name": name,
        "template": template,
        "priority": priority,
        "context": context,
        "expires_at": expires_at.isoformat() if expires_at else None,
    }
    # The broker call is blocking network I/O: keep it off the event loop.
    await anyio.to_thread.run_sync(enqueue, payload, quota.QUEUE[priority])
    return event.id


class Outcome:
    SENT = "sent"
    HELD = "held"
    RETRY = "retry"
    FAILED = "failed"
    EXPIRED = "expired"


async def _mark(
    sessionmaker: async_sessionmaker[AsyncSession], event_id: str, **values: Any
) -> None:
    async with sessionmaker() as session:
        await session.execute(
            update(EmailEvent).where(EmailEvent.id == uuid.UUID(event_id)).values(**values)
        )
        await session.commit()


async def deliver(
    payload: dict[str, Any],
    *,
    settings: Settings,
    redis: Redis,
    provider: EmailProvider,
    sessionmaker: async_sessionmaker[AsyncSession],
    now: datetime | None = None,
) -> str:
    """One delivery attempt. Returns an Outcome; the task schedules what comes next."""
    now = now or datetime.now(UTC)
    event_id = payload["event_id"]
    priority: quota.Priority = payload["priority"]
    expires = payload.get("expires_at")
    if expires and datetime.fromisoformat(expires) <= now:
        # The link inside has expired: sending it now would only confuse.
        await _mark(sessionmaker, event_id, status="failed", error="link expired before sending")
        return Outcome.EXPIRED
    if not quota.try_reserve(redis, priority, settings, now):
        logger.warning(
            "email_held_daily_cap",
            extra={"priority": priority, "sent_today": quota.sent_today(redis, now)},
        )
        await _mark(sessionmaker, event_id, status="held")
        return Outcome.HELD
    rendered = render(payload["template"], settings.brand_name, payload["context"])
    message = OutgoingEmail(
        to=payload["to"],
        to_name=payload["name"],
        subject=rendered.subject,
        text=rendered.text,
        html=rendered.html,
        tag=payload["template"],
    )
    try:
        message_id = provider.send(message)
    except ProviderUnavailable as exc:
        quota.release(redis, now)
        logger.warning("email_provider_unavailable", extra={"error": str(exc)})
        await _mark(sessionmaker, event_id, error=str(exc)[:500])
        return Outcome.RETRY
    except ProviderRejected as exc:
        quota.release(redis, now)
        logger.error("email_rejected", extra={"error": str(exc)})
        await _mark(sessionmaker, event_id, status="failed", error=str(exc)[:500])
        return Outcome.FAILED
    await _mark(
        sessionmaker,
        event_id,
        status="sent",
        provider_message_id=message_id[:255],
        sent_at=now,
        error=None,
    )
    return Outcome.SENT

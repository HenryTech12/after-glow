"""Web push delivery (D-145): which notices become pushes, and sending them in a worker.

A push goes only to browsers subscribed after the person turned push on, never in their quiet
hours (the caller checks), and not to a browser whose profile is in Data Saver unless the
person ticked "push in Data Saver too" when subscribing. Payloads carry no more than the bell
shows: a title, a line and where to go.
"""

import hashlib
import logging
import uuid
from datetime import UTC, datetime
from typing import Any, Protocol

import anyio
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.integrations.push import (
    PushGone,
    PushMessage,
    PushRejected,
    PushSender,
    PushUnavailable,
    b64url,
)
from app.modules.email.service import Enqueue
from app.modules.notifications.models import PushSubscription
from app.modules.profiles.models import Profile

logger = logging.getLogger("afterglow.push")

QUEUE = "notifications"
# A subscription that keeps failing (not gone, just refused) is dropped after this many.
MAX_FAILURES = 5
URGENT = frozenset({"party_invite", "party_reminder", "party_live", "party_cancelled"})


class Pushable(Protocol):
    @property
    def user_id(self) -> uuid.UUID: ...
    @property
    def kind(self) -> str: ...
    @property
    def key(self) -> str: ...
    @property
    def title(self) -> str: ...
    @property
    def body(self) -> str: ...
    @property
    def href(self) -> str: ...


def topic(key: str) -> str:
    """A Topic header (32 URL-safe characters at most): a newer push with the same topic
    replaces an undelivered older one, e.g. group posts while the phone is offline."""
    return b64url(hashlib.sha256(key.encode()).digest())[:32]


def payload_for(n: Pushable) -> dict[str, Any]:
    return {
        "push": True,
        "user_id": str(n.user_id),
        "message": {"title": n.title, "body": n.body, "href": n.href, "tag": n.key},
        "urgency": "high" if n.kind in URGENT else "normal",
        "topic": topic(n.key),
    }


async def users_with_subscriptions(db: AsyncSession, user_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    if not user_ids:
        return set()
    return set(
        await db.scalars(
            select(PushSubscription.user_id)
            .where(PushSubscription.user_id.in_(user_ids))
            .distinct()
        )
    )


async def enqueue_for(db: AsyncSession, enqueue: Enqueue, notices: list[Any]) -> int:
    """Hands each notice whose person has a subscribed browser to the push queue."""
    subscribed = await users_with_subscriptions(db, {n.user_id for n in notices})
    sent = 0
    for n in notices:
        if n.user_id in subscribed:
            await anyio.to_thread.run_sync(enqueue, payload_for(n), QUEUE)
            sent += 1
    return sent


async def deliver(
    payload: dict[str, Any],
    *,
    sender: PushSender,
    sessionmaker: async_sessionmaker[AsyncSession],
    now: datetime | None = None,
) -> dict[str, int]:
    """Sends one notice to each of the person's subscribed browsers. Returns counts; a
    temporary failure raises PushUnavailable once every browser has been tried, so the task
    retries (a browser that already got it gets it again: the Topic header collapses it)."""
    at = now or datetime.now(UTC)
    user_id = uuid.UUID(payload["user_id"])
    counts = {"sent": 0, "skipped": 0, "gone": 0, "failed": 0}
    retry = False
    async with sessionmaker() as db:
        rows = (
            await db.execute(
                select(PushSubscription, Profile.data_mode)
                .outerjoin(Profile, Profile.id == PushSubscription.profile_id)
                .where(PushSubscription.user_id == user_id)
            )
        ).all()
        for sub, data_mode in rows:
            if data_mode == "saver" and not sub.data_saver_ok:
                counts["skipped"] += 1
                continue
            message = PushMessage(
                endpoint=sub.endpoint,
                p256dh=sub.p256dh_key,
                auth_secret=sub.auth_secret,
                payload=payload["message"],
                urgency=payload.get("urgency", "normal"),
                topic=payload.get("topic"),
            )
            try:
                await anyio.to_thread.run_sync(sender.send, message)
            except PushGone:
                await db.execute(delete(PushSubscription).where(PushSubscription.id == sub.id))
                counts["gone"] += 1
                continue
            except PushUnavailable:
                retry = True
                continue
            except (PushRejected, ValueError) as exc:
                logger.warning("push_rejected", extra={"error": str(exc)[:200]})
                counts["failed"] += 1
                if sub.failures + 1 >= MAX_FAILURES:
                    await db.execute(delete(PushSubscription).where(PushSubscription.id == sub.id))
                else:
                    await db.execute(
                        update(PushSubscription)
                        .where(PushSubscription.id == sub.id)
                        .values(failures=PushSubscription.failures + 1)
                    )
                continue
            await db.execute(
                update(PushSubscription)
                .where(PushSubscription.id == sub.id)
                .values(last_sent_at=at, failures=0)
            )
            counts["sent"] += 1
        await db.commit()
    if retry:
        raise PushUnavailable("a push service was unavailable")
    return counts

"""The suppression list (D-142): addresses we never email again, fed by Brevo's bounce and
complaint webhook.

- Hard bounces, invalid addresses and addresses Brevo has blocked: suppressed at once.
- Spam complaints: suppressed at once. The person can turn email back on from their settings
  while signed in (that proves they still hold the account, and asks again in so many words).
- Soft bounces (a full mailbox, a server down): suppressed after SOFT_BOUNCE_LIMIT within
  SOFT_BOUNCE_WINDOW, so one bad day never stops security email for good.

Rows hold a keyed hash of the normalised address, never the address: the list cannot be read
back into addresses, and it stays after an account is erased, so a dead address stays unmailed.
"""

import hashlib
import hmac
from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.email.models import EmailSuppression

Reason = Literal["hard_bounce", "invalid", "blocked", "spam", "soft_bounce"]
IMMEDIATE: frozenset[str] = frozenset({"hard_bounce", "invalid", "blocked", "spam"})
# Reasons the person may lift themselves: the address works, they only asked us to stop (or a
# mailbox was full for a while). A hard bounce or invalid address needs a new address.
RESUMABLE: frozenset[str] = frozenset({"spam", "blocked", "soft_bounce"})
SOFT_BOUNCE_LIMIT = 3
SOFT_BOUNCE_WINDOW = timedelta(days=30)


def normalise(address: str) -> str:
    return address.strip().lower()


def address_hash(settings: Settings, address: str) -> bytes:
    return hmac.new(
        settings.secret_key.encode(),
        f"email-suppression:{normalise(address)}".encode(),
        hashlib.sha256,
    ).digest()


async def reason_for(db: AsyncSession, settings: Settings, address: str) -> str | None:
    """Why this address is suppressed, or None when we may email it."""
    row = (
        await db.scalars(
            select(EmailSuppression).where(
                EmailSuppression.address_hash == address_hash(settings, address),
                EmailSuppression.suppressed.is_(True),
            )
        )
    ).first()
    return row.reason if row else None


async def record(
    db: AsyncSession,
    settings: Settings,
    address: str,
    reason: Reason,
    now: datetime | None = None,
) -> bool:
    """Notes one bounce or complaint. Returns whether the address is now suppressed. Does not
    commit."""
    at = now or datetime.now(UTC)
    key = address_hash(settings, address)
    row = (
        await db.scalars(
            select(EmailSuppression).where(EmailSuppression.address_hash == key).with_for_update()
        )
    ).first()
    if row is None:
        made = await db.execute(
            insert(EmailSuppression)
            .values(
                address_hash=key,
                reason=reason,
                suppressed=reason in IMMEDIATE,
                soft_bounces=1 if reason == "soft_bounce" else 0,
                created_at=at,
                updated_at=at,
            )
            .on_conflict_do_nothing(index_elements=["address_hash"])
            .returning(EmailSuppression.suppressed)
        )
        created = made.scalar_one_or_none()
        if created is not None:
            return bool(created)
        # Another webhook delivery made the row first: count this event on it.
        row = (
            await db.scalars(
                select(EmailSuppression)
                .where(EmailSuppression.address_hash == key)
                .with_for_update()
            )
        ).one()
    if reason in IMMEDIATE:
        # A stronger reason replaces a soft one; a suppressed address keeps its first reason
        # unless this one can't be lifted by its owner (a hard bounce outranks a complaint).
        if not row.suppressed or (row.reason in RESUMABLE and reason not in RESUMABLE):
            row.reason = reason
        row.suppressed = True
    else:
        if at - row.updated_at > SOFT_BOUNCE_WINDOW:
            row.soft_bounces = 0
        row.soft_bounces += 1
        if not row.suppressed and row.soft_bounces >= SOFT_BOUNCE_LIMIT:
            row.suppressed = True
            row.reason = "soft_bounce"
    row.updated_at = at
    return row.suppressed


async def resume(db: AsyncSession, settings: Settings, address: str) -> bool:
    """Lifts a suppression the owner may lift (RESUMABLE). Returns whether email may now go to
    the address. Does not commit."""
    reason = await reason_for(db, settings, address)
    if reason is None:
        return True
    if reason not in RESUMABLE:
        return False
    await db.execute(
        delete(EmailSuppression).where(
            EmailSuppression.address_hash == address_hash(settings, address)
        )
    )
    return True

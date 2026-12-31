"""The scheduled clean-up (D-066): accounts past their deletion grace period are erased, with
everything that belongs to them (foreign keys cascade; groups they own are handed over first,
D-135, and their ratings leave each title's average, D-141); ended sessions, used-up links
and pending sign-ups are removed."""

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.modules.audit.service import record
from app.modules.auth.models import EmailToken, Session, SignupRequest
from app.modules.community.people import hand_over_groups, withdraw_ratings
from app.modules.users.models import User

logger = logging.getLogger("afterglow.accounts")

BATCH = 200


async def purge(
    sessionmaker: async_sessionmaker[AsyncSession], settings: Settings, now: datetime | None = None
) -> dict[str, int]:
    now = now or datetime.now(UTC)
    erased = 0
    async with sessionmaker() as db:
        while True:
            due = list(
                await db.scalars(
                    select(User.id)
                    .where(User.delete_after.is_not(None), User.delete_after <= now)
                    .order_by(User.delete_after)
                    .limit(BATCH)
                    .with_for_update(skip_locked=True)
                )
            )
            if not due:
                break
            await hand_over_groups(db, due)
            await withdraw_ratings(db, users=due)
            await db.execute(delete(User).where(User.id.in_(due)))
            for user_id in due:
                # The record outlives the account; it names no personal data.
                await record(
                    db,
                    actor=None,
                    action="account.deleted",
                    target_type="user",
                    target_id=str(user_id),
                )
            await db.commit()
            erased += len(due)
        idle_since = now - timedelta(days=settings.session_idle_days)
        sessions = await db.execute(
            delete(Session).where(
                or_(Session.expires_at <= now, Session.last_seen_at <= idle_since)
            )
        )
        links = await db.execute(delete(EmailToken).where(EmailToken.expires_at <= now))
        signups = await db.execute(delete(SignupRequest).where(SignupRequest.expires_at <= now))
        await db.commit()
    counts = {
        "accounts": erased,
        "sessions": int(sessions.rowcount or 0),  # type: ignore[attr-defined]
        "links": int(links.rowcount or 0),  # type: ignore[attr-defined]
        "signups": int(signups.rowcount or 0),  # type: ignore[attr-defined]
    }
    logger.info("accounts_purged", extra=counts)
    return counts

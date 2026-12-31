"""The daily digest (D-143): one email a day at most with everything that could wait, so the
free plan's 300 sends a day go to security email and what can't wait.

A notice that can wait becomes a pending digest item (one per key: more posts in the same group
raise its count). The digest goes out at EMAIL_DIGEST_HOUR in the person's own time zone (their
quiet-hours zone), or when their quiet hours end if that hour falls inside them. The beat runs
`run` hourly; a person is due when their latest digest time has passed since their oldest
pending item, so a missed run catches up and a second run sends nothing twice.
"""

import json
import logging
import uuid
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, literal, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.modules.email.models import EmailDigestItem
from app.modules.email.service import Enqueue, queue_email
from app.modules.users import settings as user_settings
from app.modules.users.models import User

logger = logging.getLogger("afterglow.email")

# Items shown in one digest; the rest are counted ("and 4 more") and stay in the bell.
SHOWN = 12
BATCH = 500


def _send_time(quiet: user_settings.QuietHours, settings: Settings, day: datetime) -> datetime:
    """The digest time on `day`'s local date (an aware local datetime)."""
    zone = ZoneInfo(quiet.timezone)
    local = datetime.combine(day.date(), time(settings.email_digest_hour), tzinfo=zone)
    if user_settings.in_quiet_hours(quiet, local):
        end = time.fromisoformat(quiet.end)
        moved = datetime.combine(local.date(), end, tzinfo=zone)
        local = moved if moved > local else moved + timedelta(days=1)
    return local


def next_send(quiet: user_settings.QuietHours, settings: Settings, now: datetime) -> datetime:
    """The next digest time at or after `now` (UTC)."""
    local_now = now.astimezone(ZoneInfo(quiet.timezone))
    for offset in (-1, 0, 1, 2):
        candidate = _send_time(quiet, settings, local_now + timedelta(days=offset))
        if candidate >= local_now:
            return candidate.astimezone(UTC)
    raise AssertionError("no digest time in three days")


def previous_send(quiet: user_settings.QuietHours, settings: Settings, now: datetime) -> datetime:
    """The latest digest time at or before `now` (UTC)."""
    local_now = now.astimezone(ZoneInfo(quiet.timezone))
    for offset in (1, 0, -1, -2):
        candidate = _send_time(quiet, settings, local_now + timedelta(days=offset))
        if candidate <= local_now:
            return candidate.astimezone(UTC)
    raise AssertionError("no digest time in three days")


async def add(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    category: str,
    key: str,
    title: str,
    body: str,
    href: str,
    now: datetime,
    many: str | None = None,
) -> None:
    """Adds a pending item, or counts one more on the pending item with this key. With `many`
    (e.g. " new posts in Lagos Movie Club") a repeated item's title becomes "<count><many>".
    Does not commit."""
    stmt = insert(EmailDigestItem).values(
        user_id=user_id,
        category=category,
        key=key,
        title=title[:120],
        body=body[:200],
        href=href,
        count=1,
        created_at=now,
        updated_at=now,
    )
    counted = EmailDigestItem.count + 1
    title_now = func.left(func.concat(counted, literal(many)), 120) if many else stmt.excluded.title
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "key"],
            index_where=EmailDigestItem.sent_at.is_(None),
            set_={
                "count": counted,
                "title": title_now,
                "body": stmt.excluded.body,
                "href": stmt.excluded.href,
                "updated_at": now,
            },
        )
    )


async def send_one(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    user_id: uuid.UUID,
    now: datetime,
) -> bool:
    """Builds and queues one person's digest. Returns whether an email was queued. Commits."""
    user = await db.get(User, user_id)
    items = list(
        await db.scalars(
            select(EmailDigestItem)
            .where(EmailDigestItem.user_id == user_id, EmailDigestItem.sent_at.is_(None))
            .order_by(EmailDigestItem.updated_at.desc())
            .with_for_update(skip_locked=True)
        )
    )
    if not items:
        return False
    prefs = await user_settings.load(db, user_id)
    wanted = [i for i in items if prefs.notifications.get(i.category, {}).get("email", False)]
    unwanted = {i.id for i in items} - {i.id for i in wanted}
    if unwanted:
        # Email for these was turned off after they were queued: they stay in the bell only.
        await db.execute(delete(EmailDigestItem).where(EmailDigestItem.id.in_(unwanted)))
    able = user is not None and user.email_verified_at is not None and user.delete_after is None
    if not wanted or not able or user is None:
        if wanted:
            await db.execute(delete(EmailDigestItem).where(EmailDigestItem.user_id == user_id))
        await db.commit()
        return False
    await db.execute(
        update(EmailDigestItem)
        .where(EmailDigestItem.id.in_([i.id for i in wanted]))
        .values(sent_at=now)
    )
    base = settings.public_web_url.rstrip("/")
    shown = [{"title": i.title, "body": i.body, "link": f"{base}{i.href}"} for i in wanted[:SHOWN]]
    if len(wanted) > SHOWN:
        shown.append(
            {
                "title": f"And {len(wanted) - SHOWN} more",
                "body": "Everything else is in your notifications.",
                "link": f"{base}/notifications",
            }
        )
    total = sum(i.count for i in wanted)
    # queue_email commits the items' sent_at with the email record, in one transaction.
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template="digest",
        priority="bulk",
        context={
            "name": user.display_name,
            "link": f"{base}/notifications",
            "count": str(total),
            "items": json.dumps(shown),
        },
        enqueue=enqueue,
        scope="digest",
    )
    return True


async def run(
    sessionmaker: async_sessionmaker[AsyncSession],
    settings: Settings,
    enqueue: Enqueue,
    now: datetime | None = None,
) -> dict[str, int]:
    """Queues every digest that is due. Safe to run as often as wanted."""
    at = now or datetime.now(UTC)
    counts = {"checked": 0, "queued": 0}
    async with sessionmaker() as db:
        pending = (
            await db.execute(
                select(EmailDigestItem.user_id, func.min(EmailDigestItem.created_at))
                .where(EmailDigestItem.sent_at.is_(None))
                .group_by(EmailDigestItem.user_id)
                .limit(BATCH)
            )
        ).all()
        for user_id, oldest in pending:
            counts["checked"] += 1
            prefs = await user_settings.load(db, user_id)
            if previous_send(prefs.quiet_hours, settings, at) < oldest:
                continue
            if await send_one(db, settings, enqueue, user_id, at):
                counts["queued"] += 1
        # Sent items are kept a week (support questions), then removed.
        await db.execute(
            delete(EmailDigestItem).where(
                EmailDigestItem.sent_at.is_not(None),
                EmailDigestItem.sent_at < at - timedelta(days=7),
            )
        )
        await db.commit()
    logger.info("email_digests", extra=counts)
    return counts

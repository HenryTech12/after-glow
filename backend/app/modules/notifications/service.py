"""Notices to people (spec 8.14, 10): an in-app row, and an email when their settings ask for
one. Push arrives with Increment 12 (web push); its preference is stored already.

Every notice has a key (e.g. `party_invite:{party}`): a person gets one notice per key, so a
retry or a second beat tick never sends it twice.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.email.quota import Priority
from app.modules.email.service import Enqueue, queue_email
from app.modules.notifications.models import Notification
from app.modules.parties.models import Party, PartyInvite, PartyMember
from app.modules.users import settings as user_settings
from app.modules.users.models import User

# Which preference row governs each kind of notice.
CATEGORY = {
    "party_invite": "party_invites",
    "party_request": "party_invites",
    "party_cancelled": "party_invites",
    "party_reminder": "party_reminders",
    "party_live": "party_reminders",
    "new_episode": "new_episodes",
    "mention": "replies_mentions",
    "reply": "replies_mentions",
    "request_arrived": "requests",
    "producer_approved": "studio",
    "producer_declined": "studio",
}
# Notices that are only useful right now: in quiet hours they skip the email (the in-app
# notice still waits in the bell). Invites and cancellations are emailed anyway, the email
# provider queueing them; they are not time-critical alerts but records people need.
TIME_SENSITIVE = frozenset({"party_reminder", "party_live"})
LIST_LIMIT = 50
# Notices that carry Accept / Decline: invites, and Party requests (D-083).
INVITE_KINDS = ("party_invite", "party_request")


@dataclass(frozen=True)
class Notice:
    user_id: uuid.UUID
    kind: str
    key: str
    title: str
    body: str
    href: str
    party_id: str | None = None
    # Email template and its extra context; None for in-app only.
    email: str | None = None
    context: dict[str, str] = field(default_factory=dict)
    # The email queue: party notices by default; news that can wait a day goes in bulk.
    priority: Priority = "party"


def in_quiet_hours(quiet: user_settings.QuietHours, at: datetime) -> bool:
    if not quiet.enabled:
        return False
    local = at.astimezone(ZoneInfo(quiet.timezone)).time()
    start = time.fromisoformat(quiet.start)
    end = time.fromisoformat(quiet.end)
    if start == end:
        return False
    if start < end:
        return start <= local < end
    return local >= start or local < end


async def send(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    notices: list[Notice],
    now: datetime | None = None,
) -> int:
    """Delivers the notices; returns how many in-app rows were new. Commits."""
    at = now or datetime.now(UTC)
    created = 0
    emails: list[tuple[Notice, User]] = []
    for notice in notices:
        prefs = await user_settings.load(db, notice.user_id)
        channels = prefs.notifications.get(CATEGORY[notice.kind], {})
        new = True
        if channels.get("in_app", True):
            result = await db.execute(
                insert(Notification)
                .values(
                    user_id=notice.user_id,
                    kind=notice.kind,
                    key=notice.key,
                    title=notice.title[:120],
                    body=notice.body[:200],
                    href=notice.href,
                    party_id=notice.party_id,
                )
                .on_conflict_do_nothing()
                .returning(Notification.id)
            )
            new = result.scalar_one_or_none() is not None
            created += int(new)
        if not new or notice.email is None or not channels.get("email", False):
            continue
        if notice.kind in TIME_SENSITIVE and in_quiet_hours(prefs.quiet_hours, at):
            continue
        user = await db.get(User, notice.user_id)
        if user is None or user.email_verified_at is None or user.delete_after is not None:
            continue
        emails.append((notice, user))
    await db.commit()
    base = settings.public_web_url.rstrip("/")
    for notice, user in emails:
        await queue_email(
            db,
            user_id=user.id,
            to=user.email,
            name=user.display_name,
            template=notice.email or "",
            priority=notice.priority,
            context={"name": user.display_name, "link": f"{base}{notice.href}", **notice.context},
            enqueue=enqueue,
        )
    return created


@dataclass(frozen=True)
class Shown:
    id: str
    kind: str
    title: str
    body: str
    href: str
    created_at: datetime
    read: bool
    party_id: str | None
    actionable: bool


async def recent(db: AsyncSession, user_id: uuid.UUID) -> list[Shown]:
    rows = list(
        await db.scalars(
            select(Notification)
            .where(Notification.user_id == user_id)
            .order_by(Notification.created_at.desc())
            .limit(LIST_LIMIT)
        )
    )
    # An invite is actionable while it is still open: the party has not ended or been
    # cancelled, the invite is pending, and none of the person's profiles is in the party.
    party_ids = {r.party_id for r in rows if r.kind in INVITE_KINDS and r.party_id}
    open_invites: set[str] = set()
    if party_ids:
        now = datetime.now(UTC)
        found = await db.execute(
            select(PartyInvite.party_id)
            .join(Party, Party.id == PartyInvite.party_id)
            .where(
                PartyInvite.party_id.in_(party_ids),
                PartyInvite.user_id == user_id,
                PartyInvite.status.in_(("pending", "request")),
                Party.ended_at.is_(None),
                Party.cancelled_at.is_(None),
                Party.expires_at > now,
            )
        )
        open_invites = {row[0] for row in found}
        joined = await db.execute(
            select(PartyMember.party_id).where(
                PartyMember.party_id.in_(open_invites),
                PartyMember.user_id == user_id,
                PartyMember.status.in_(("joined", "pending")),
            )
        )
        open_invites -= {row[0] for row in joined}
    return [
        Shown(
            id=str(r.id),
            kind=r.kind,
            title=r.title,
            body=r.body,
            href=r.href,
            created_at=r.created_at,
            read=r.read_at is not None,
            party_id=r.party_id,
            actionable=r.kind in INVITE_KINDS and r.party_id in open_invites,
        )
        for r in rows
    ]


async def mark_read(db: AsyncSession, user_id: uuid.UUID, ids: list[uuid.UUID] | None) -> None:
    query = update(Notification).where(
        Notification.user_id == user_id, Notification.read_at.is_(None)
    )
    if ids is not None:
        query = query.where(Notification.id.in_(ids))
    await db.execute(query.values(read_at=datetime.now(UTC)))
    await db.commit()


async def read_for_party(db: AsyncSession, user_id: uuid.UUID, party_id: str) -> None:
    """Accepting or declining an invite settles its notice."""
    await db.execute(
        update(Notification)
        .where(
            Notification.user_id == user_id,
            Notification.party_id == party_id,
            Notification.kind.in_(INVITE_KINDS),
            Notification.read_at.is_(None),
        )
        .values(read_at=datetime.now(UTC))
    )

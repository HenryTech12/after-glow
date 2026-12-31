"""Notices to people (spec 8.14, 10, D-143 to D-146): an in-app row, a web push and an email,
each when the person's settings ask for it.

- Push: never in quiet hours; the browser shows it, so it only goes to browsers that were
  subscribed after the person turned push on (D-145).
- Email: only what can't wait goes out at once (party reminders, "party is live", and invites
  or cancellations for a party before the next digest); everything else waits for the
  person's daily digest (D-143). In quiet hours nothing is emailed at once.

Every notice has a key (e.g. `party_invite:{party}`): a person gets one notice per key, so a
retry or a second beat tick never sends it twice.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime

from sqlalchemy import case, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.email import digest
from app.modules.email.quota import Priority
from app.modules.email.service import Enqueue, queue_email
from app.modules.notifications import push
from app.modules.notifications.models import Notification
from app.modules.parties.models import Party, PartyInvite, PartyMember
from app.modules.users import settings as user_settings
from app.modules.users.models import User
from app.modules.users.settings import in_quiet_hours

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
    "group_posts": "groups",
}
# Notices that are only useful right now: in quiet hours they skip the email (the in-app
# notice still waits in the bell). Invites and cancellations are emailed anyway, the email
# provider queueing them; they are not time-critical alerts but records people need.
TIME_SENSITIVE = frozenset({"party_reminder", "party_live"})
# Emailed at once when the party is before the next digest; otherwise they wait for it.
TIMED = frozenset({"party_invite", "party_cancelled"})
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
    # When the thing it is about happens (a party's start): decides digest or email now.
    at: datetime | None = None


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
    pushes: list[Notice] = []
    for notice in notices:
        prefs = await user_settings.load(db, notice.user_id)
        channels = prefs.notifications.get(CATEGORY[notice.kind], {})
        quiet = in_quiet_hours(prefs.quiet_hours, at)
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
        if not new:
            continue
        if channels.get("push", False) and not quiet:
            pushes.append(notice)
        if notice.email is None or not channels.get("email", False):
            continue
        user = await db.get(User, notice.user_id)
        if user is None or user.email_verified_at is None or user.delete_after is not None:
            continue
        due = digest.next_send(prefs.quiet_hours, settings, at)
        now_or_never = notice.kind in TIME_SENSITIVE or (
            notice.kind in TIMED and (notice.at is None or notice.at <= due)
        )
        if now_or_never:
            # In quiet hours it isn't emailed at all: by the time the digest goes, it is over.
            if not quiet:
                emails.append((notice, user))
            continue
        await digest.add(
            db,
            user_id=notice.user_id,
            category=CATEGORY[notice.kind],
            key=notice.key,
            title=notice.title,
            body=notice.body,
            href=notice.href,
            now=at,
        )
    await db.commit()
    await push.enqueue_for(db, enqueue, pushes)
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
            scope=CATEGORY[notice.kind],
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
    count: int


async def unread_count(db: AsyncSession, user_id: uuid.UUID) -> int:
    return int(
        await db.scalar(
            select(func.count()).where(
                Notification.user_id == user_id, Notification.read_at.is_(None)
            )
        )
        or 0
    )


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
            count=r.count,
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


async def mark_read_by_key(db: AsyncSession, user_id: uuid.UUID, key: str) -> None:
    """Marks the notice with this key read (e.g. opening a group reads its posts notice).
    Does not commit."""
    await db.execute(
        update(Notification)
        .where(
            Notification.user_id == user_id,
            Notification.key == key,
            Notification.read_at.is_(None),
        )
        .values(read_at=datetime.now(UTC))
    )


def group_posts_title(count: int, group: str) -> str:
    return f"{count} new post{'s' if count != 1 else ''} in {group}"[:120]


async def group_posts(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    *,
    group_id: str,
    group_name: str,
    author_name: str,
    preview: str,
    recipients: list[uuid.UUID],
    now: datetime | None = None,
) -> int:
    """One notice per person per group (D-146): "5 new posts in Lagos Movie Club". A read
    notice starts counting again from 1; an unread one counts up and moves to the top. Only
    the first post since the person last read it is pushed; the digest counts them all.
    Commits. Returns how many people were told."""
    at = now or datetime.now(UTC)
    key = f"group_posts:{group_id}"
    href = f"/groups/{group_id}"
    body = f"{author_name}: {preview}"[:200]
    pushes: list[Notice] = []
    told = 0
    for user_id in recipients:
        prefs = await user_settings.load(db, user_id)
        channels = prefs.notifications.get("groups", {})
        if channels.get("in_app", False):
            stmt = insert(Notification).values(
                user_id=user_id,
                kind="group_posts",
                key=key,
                title=group_posts_title(1, group_name),
                body=body,
                href=href,
                count=1,
                created_at=at,
            )
            restart = Notification.read_at.is_not(None)
            counted = case((restart, 1), else_=Notification.count + 1)
            row = await db.execute(
                stmt.on_conflict_do_update(
                    index_elements=["user_id", "key"],
                    set_={
                        "count": counted,
                        "title": func.left(
                            func.concat(
                                counted,
                                case((counted == 1, " new post in "), else_=" new posts in "),
                                group_name,
                            ),
                            120,
                        ),
                        "body": body,
                        "read_at": None,
                        "created_at": at,
                    },
                ).returning(Notification.count)
            )
            count = row.scalar_one()
            told += 1
        else:
            count = 1
        notice = Notice(
            user_id=user_id,
            kind="group_posts",
            key=key,
            title=group_posts_title(count, group_name),
            body=body,
            href=href,
        )
        if count == 1 and channels.get("push", False) and not in_quiet_hours(prefs.quiet_hours, at):
            pushes.append(notice)
        if channels.get("email", False):
            await digest.add(
                db,
                user_id=user_id,
                category="groups",
                key=key,
                title=group_posts_title(1, group_name),
                body=body,
                href=href,
                now=at,
                many=f" new posts in {group_name}",
            )
    await db.commit()
    await push.enqueue_for(db, enqueue, pushes)
    return told

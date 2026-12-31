"""Watch party rules (spec 8.9, D-080). Every rule is enforced here, on the server.

- Accounts only: no guests, ever. A profile must be chosen (membership is per profile).
- No public parties: a party is reached only through an invite (to an account) or its code.
  A party someone is not part of answers PARTY_NOT_FOUND, whether or not it exists.
- Kids profiles never host, never join by code, and join only parties hosted from their own
  account (the "household" invite). They get no call.
- Every member streams the film under their own playback session: rights, territory, age and
  the account's stream limit apply to each person (eligibility is shown per viewer, and the
  player's own authorisation refuses what it must).
- The host controls play, pause and seek (or everyone, with shared control).
- When the host leaves (or is gone longer than PARTY_PRESENCE_STALE_SECONDS) the role moves to
  the member who has been present longest; a party with nobody left ends.
"""

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import Select, and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import security
from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce, hit
from app.modules.audit.service import record
from app.modules.catalogue import availability as rule
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Episode, Season, Title
from app.modules.circles.models import UserBlock
from app.modules.community import people as follows
from app.modules.email.service import Enqueue
from app.modules.notifications import service as notices
from app.modules.parties import codes, extensions, presence
from app.modules.parties.models import (
    Party,
    PartyCode,
    PartyInvite,
    PartyMember,
    PartyMessage,
    PartyReminder,
)
from app.modules.parties.schemas import (
    CallInfo,
    Highlight,
    Invitees,
    JoinOut,
    PartyIn,
    PartyOut,
    PartyPatch,
    PartyPlayback,
    PartyRecap,
    PartyTitle,
    Person,
    ReactionCount,
)
from app.modules.profiles.models import Profile
from app.modules.users import settings as user_settings
from app.modules.users.models import User
from app.realtime import bus

MAX_INVITEES = 30
MAX_OPEN_HOSTED = 5
MAX_AHEAD = timedelta(days=30)
REMINDER_AHEAD = timedelta(minutes=10)
CONTACTS_LIMIT = 100
CREATE_LIMIT = Limit("party_create", 20, 3600)
INVITE_LIMIT = Limit("party_invite", 60, 3600)
CODE_IP_WINDOW_SECONDS = 600
# Invites still waiting for an answer: ordinary invites, and Party requests (D-083).
OPEN_INVITE = ("pending", "request")
PLAYBACK_LIMIT = Limit("party_playback", 120, 60)
NOT_FOUND = ("PARTY_NOT_FOUND", "This party has ended or you are not part of it.", 404)
CODE_INVALID = ("PARTY_CODE_INVALID", "Code not valid or expired.", 404)


def now() -> datetime:
    return datetime.now(UTC)


def iso(at: datetime) -> str:
    return at.astimezone(UTC).isoformat().replace("+00:00", "Z")


def channel(party_id: str) -> str:
    return f"party:{party_id}"


def _mac(settings: Settings, value: str) -> str:
    return hmac.new(settings.secret_key.encode(), value.encode(), hashlib.sha256).hexdigest()


def person_id(settings: Settings, profile_id: uuid.UUID) -> str:
    """A party member (a profile), as other members see them."""
    return "pp_" + _mac(settings, f"party-profile:{profile_id}")[:20]


def account_id(settings: Settings, user_id: uuid.UUID) -> str:
    """Someone who can be invited (an account), as the inviter sees them."""
    return "pu_" + _mac(settings, f"party-user:{user_id}")[:20]


def email_digest(settings: Settings, email: str) -> bytes:
    return hmac.new(
        settings.secret_key.encode(), f"party-email:{email}".encode(), hashlib.sha256
    ).digest()


def mask_email(email: str) -> str:
    name, _, domain = email.partition("@")
    return f"{name[:1]}•••@{domain}"[:64]


@dataclass
class Me:
    user: User
    profile: Profile
    scope: Scope


def me_of(user: User, profile: Profile, scope: Scope) -> Me:
    if user.delete_after is not None:
        raise AppError(
            "ACCOUNT_CLOSING", "Your account is set to be deleted, so parties are closed.", 403
        )
    return Me(user=user, profile=profile, scope=scope)


def status_of(p: Party, at: datetime) -> str:
    if p.cancelled_at is not None:
        return "cancelled"
    if p.ended_at is not None or at >= p.expires_at:
        return "ended"
    return "live" if at >= p.starts_at else "scheduled"


def is_open(p: Party, at: datetime) -> bool:
    return status_of(p, at) in ("scheduled", "live")


def current_playback(p: Party, at: datetime, runtime_sec: float) -> PartyPlayback:
    position = p.position_sec
    if p.playing and status_of(p, at) == "live":
        position = min(position + max((at - p.playback_at).total_seconds(), 0), runtime_sec)
    return PartyPlayback(position_sec=round(position, 3), playing=p.playing, updated_at=iso(at))


async def emit(redis: Redis, settings: Settings, party_id: str, event: dict[str, Any]) -> None:
    await bus.publish(
        redis,
        channel(party_id),
        {"channel": channel(party_id), **event},
        settings.realtime_backlog,
    )


async def changed(
    redis: Redis, settings: Settings, party_id: str, reason: str, target: str | None = None
) -> None:
    """Tells the room the party itself changed (members, host, settings): clients reload it."""
    event: dict[str, Any] = {"type": "party", "reason": reason}
    if target is not None:
        event["target"] = target
    await emit(redis, settings, party_id, event)


# ---- Loading -----------------------------------------------------------------------------------


async def _runtime_sec(db: AsyncSession, p: Party, title: Title) -> float:
    if p.episode_id:
        duration = await db.scalar(select(Episode.duration_sec).where(Episode.id == p.episode_id))
        if duration:
            return float(duration)
    return float(title.runtime_min * 60)


async def _members(db: AsyncSession, party_id: str) -> list[PartyMember]:
    return list(
        await db.scalars(
            select(PartyMember)
            .where(PartyMember.party_id == party_id)
            .order_by(PartyMember.joined_at)
        )
    )


def _role(
    p: Party, members: list[PartyMember], invites: list[PartyInvite], me: Me, at: datetime
) -> str | None:
    mine = next((m for m in members if m.profile_id == me.profile.id), None)
    if any(m.user_id == me.user.id and m.status == "removed" for m in members):
        return None
    if mine is not None:
        if mine.status == "joined":
            return mine.role
        if mine.status == "pending":
            return "pending"
        if mine.status == "left" and status_of(p, at) == "ended":
            return "member"
    if (
        is_open(p, at)
        and any(i.user_id == me.user.id and i.status in OPEN_INVITE for i in invites)
        and (not me.profile.kids or p.host_user_id == me.user.id)
    ):
        return "invited"
    return None


async def _invites(db: AsyncSession, party_id: str) -> list[PartyInvite]:
    return list(
        await db.scalars(
            select(PartyInvite).where(PartyInvite.party_id == party_id).order_by(PartyInvite.id)
        )
    )


async def _blocked_pair(db: AsyncSession, a: uuid.UUID, b: uuid.UUID) -> bool:
    found = await db.scalar(
        select(UserBlock.blocker_id).where(
            or_(
                and_(UserBlock.blocker_id == a, UserBlock.blocked_id == b),
                and_(UserBlock.blocker_id == b, UserBlock.blocked_id == a),
            )
        )
    )
    return found is not None


async def find(db: AsyncSession, party_id: str, me: Me) -> tuple[Party, str]:
    """The party and the viewer's role, or PARTY_NOT_FOUND for anyone not part of it."""
    p = await db.get(Party, party_id) if len(party_id) <= 24 else None
    if p is None:
        raise AppError(*NOT_FOUND)
    role = _role(p, await _members(db, p.id), await _invites(db, p.id), me, now())
    if role is None:
        raise AppError(*NOT_FOUND)
    if role == "invited" and await _blocked_pair(db, me.user.id, p.host_user_id):
        raise AppError(*NOT_FOUND)
    return p, role


def _require_host(role: str) -> None:
    if role != "host":
        raise AppError("PARTY_HOST_ONLY", "Only the host can do that.", 403)


def _require_open(p: Party) -> None:
    status = status_of(p, now())
    if status == "cancelled":
        raise AppError("PARTY_CANCELLED", "This party was cancelled.", 409)
    if status == "ended":
        raise AppError("PARTY_ENDED", "This party has ended.", 409)


def _require_in_room(role: str) -> None:
    if role not in ("host", "member"):
        raise AppError("PARTY_NOT_JOINED", "Accept the invite to join the room.", 403)


# ---- Views -------------------------------------------------------------------------------------


async def _people(db: AsyncSession, profile_ids: set[uuid.UUID]) -> dict[uuid.UUID, Profile]:
    if not profile_ids:
        return {}
    rows = await db.scalars(select(Profile).where(Profile.id.in_(profile_ids)))
    return {p.id: p for p in rows}


def _person(settings: Settings, profile: Profile | None, profile_id: uuid.UUID) -> Person:
    if profile is None:
        return Person(id=person_id(settings, profile_id), name="Former member", avatar="ember")
    return Person(id=person_id(settings, profile.id), name=profile.name, avatar=profile.avatar)


async def _code(db: AsyncSession, settings: Settings, party_id: str) -> str | None:
    row = await db.scalar(
        select(PartyCode)
        .where(PartyCode.party_id == party_id, PartyCode.revoked_at.is_(None))
        .order_by(PartyCode.id.desc())
        .limit(1)
    )
    if row is None:
        return None
    try:
        return security.decrypt(settings.data_encryption_key, row.code_sealed)
    except ValueError:
        return None


async def _eligible(db: AsyncSession, title: Title, me: Me) -> tuple[bool, str | None]:
    problem = rule.problem(await catalogue.facts(db, title, me.scope.territory), me.scope, now())
    if problem is None:
        return True, None
    if problem == rule.AGE_RESTRICTED:
        return False, f"{title.title} is above this profile’s age limit."
    if problem == rule.NOT_IN_REGION:
        return False, f"{title.title} isn’t available in your region."
    return False, f"{title.title} isn’t available right now."


def _call_info(settings: Settings, me: Me, p: Party) -> CallInfo:
    if not settings.livekit_url:
        return CallInfo(available=False, reason="CALL_OFF", video_slots=0)
    if me.profile.kids:
        return CallInfo(available=False, reason="KIDS_PROFILE", video_slots=0)
    return CallInfo(available=True, reason=None, video_slots=p.video_slots)


async def view(
    db: AsyncSession, redis: Redis, settings: Settings, p: Party, role: str, me: Me
) -> PartyOut:
    at = now()
    title = await db.get(Title, p.title_id)
    if title is None:
        raise AppError(*NOT_FOUND)
    summary = (await catalogue.summaries(db, [title.id], me.scope)).get(title.id)
    members = await _members(db, p.id)
    profiles = await _people(db, {m.profile_id for m in members} | {p.host_profile_id})
    invites = await _invites(db, p.id)
    status = status_of(p, at)
    host = role == "host"
    joined = [m for m in members if m.status == "joined" and m.role != "host"]
    pending = [m for m in members if m.status == "pending"]
    attended = {m.user_id for m in members if m.status in ("joined", "left")}
    open_now = status in ("scheduled", "live")
    code = await _code(db, settings, p.id) if host and open_now else None
    eligible, reason = await _eligible(db, title, me)
    reminder = await db.get(PartyReminder, (p.id, me.user.id)) is not None
    runtime = await _runtime_sec(db, p, title)
    return PartyOut(
        id=p.id,
        title=PartyTitle(
            id=title.id,
            slug=title.slug,
            title=title.title,
            artwork=summary.artwork if summary else {"key": title.slug},
            is_new=summary.is_new if summary else False,
            rating=summary.rating if summary else 0.0,
            runtime_min=max(1, round(runtime / 60)),
            kind=title.kind,
            age_rating=summary.age_rating if summary else "",
        ),
        episode_id=p.episode_id,
        host=_person(settings, profiles.get(p.host_profile_id), p.host_profile_id),
        role=role,
        status=status,
        starts_at=iso(p.starts_at),
        ends_at=iso(p.starts_at + timedelta(seconds=runtime)),
        members=[_person(settings, profiles.get(m.profile_id), m.profile_id) for m in joined],
        invited=[
            Person(
                id="pi_" + _mac(settings, f"party-invite:{i.id}")[:20], name=i.label, avatar="ember"
            )
            for i in invites
            if i.status in OPEN_INVITE and (i.user_id is None or i.user_id not in attended)
        ]
        if host
        else [],
        requests=[_person(settings, profiles.get(m.profile_id), m.profile_id) for m in pending]
        if host
        else [],
        muted=[
            person_id(settings, m.profile_id)
            for m in members
            if m.muted and m.status == "joined" and (host or m.profile_id == me.profile.id)
        ],
        locked=p.locked,
        approve_code_joins=p.approve_code_joins,
        shared_control=p.shared_control,
        code=code,
        code_expires_at=iso(p.expires_at) if code else None,
        playback=current_playback(p, at, runtime),
        server_time=iso(at),
        eligible=eligible,
        ineligible_reason=reason,
        reminder=reminder,
        recap=PartyRecap.model_validate(p.recap)
        if status == "ended" and p.recap
        else (await _recap(db, redis, settings, p) if status == "ended" else None),
        max_members=p.max_members,
        me=person_id(settings, me.profile.id) if role in ("host", "member", "pending") else None,
        # This viewer's invite is a Party request (from someone they don't follow), D-083.
        request=role == "invited"
        and not any(i.user_id == me.user.id and i.status == "pending" for i in invites)
        and any(i.user_id == me.user.id and i.status == "request" for i in invites),
        call=_call_info(settings, me, p),
    )


# ---- Lists -------------------------------------------------------------------------------------


def _mine(me: Me) -> Select[Party]:
    """Parties this viewer may see at all: a membership row of this profile, or an invite to
    this account. Narrowed by tab and role afterwards."""
    member = select(PartyMember.party_id).where(PartyMember.profile_id == me.profile.id)
    invited = select(PartyInvite.party_id).where(
        PartyInvite.user_id == me.user.id, PartyInvite.status.in_(OPEN_INVITE)
    )
    return select(Party).where(or_(Party.id.in_(member), Party.id.in_(invited)))


async def listing(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, tab: str
) -> list[PartyOut]:
    at = now()
    query = _mine(me)
    if tab == "past":
        query = (
            query.where(or_(Party.ended_at.is_not(None), Party.expires_at <= at))
            .where(Party.cancelled_at.is_(None))
            .order_by(Party.starts_at.desc())
            .limit(30)
        )
    else:
        query = (
            query.where(
                Party.ended_at.is_(None), Party.cancelled_at.is_(None), Party.expires_at > at
            )
            .order_by(Party.starts_at)
            .limit(50)
        )
    parties = list(await db.scalars(query))
    blocked = set(
        await db.scalars(select(UserBlock.blocked_id).where(UserBlock.blocker_id == me.user.id))
    )
    # Turning Party requests off (or taking invites from nobody) also hides the waiting ones.
    privacy = (await user_settings.load(db, me.user.id)).privacy
    show_requests = privacy.party_requests and privacy.who_can_invite != "nobody"
    out: list[PartyOut] = []
    for p in parties:
        role = _role(p, await _members(db, p.id), await _invites(db, p.id), me, at)
        if role is None:
            continue
        status = status_of(p, at)
        keep = {
            "invites": role == "invited" and p.host_user_id not in blocked,
            "live": status == "live" and role in ("host", "member"),
            "upcoming": status == "scheduled" and role in ("host", "member"),
            "hosting": role == "host",
            "past": status == "ended" and role in ("host", "member"),
        }[tab]
        if keep:
            shown = await view(db, redis, settings, p, role, me)
            if not shown.request or show_requests:
                out.append(shown)
    return out


async def home(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me
) -> tuple[list[PartyOut], PartyOut | None]:
    live = await listing(db, redis, settings, me, "live")
    soon = now() + timedelta(hours=2)
    # Home's banner is for invites from people you follow, never for Party requests.
    invites = [
        p
        for p in await listing(db, redis, settings, me, "invites")
        if not p.request
        and (
            p.status == "live" or datetime.fromisoformat(p.starts_at.replace("Z", "+00:00")) < soon
        )
    ]
    return live, invites[0] if invites else None


async def contacts(
    db: AsyncSession, settings: Settings, me: Me
) -> list[tuple[str, User, str, str]]:
    """Who this person can invite by name: accounts they have been in a party with (most recent
    first), then people they follow (D-138). (account id, user, display name, avatar)."""
    mine = select(PartyMember.party_id).where(
        PartyMember.user_id == me.user.id, PartyMember.status.in_(("joined", "left"))
    )
    rows = (
        await db.execute(
            select(PartyMember.user_id, PartyMember.profile_id, func.max(PartyMember.joined_at))
            .where(
                PartyMember.party_id.in_(mine),
                PartyMember.user_id != me.user.id,
                PartyMember.status.in_(("joined", "left")),
            )
            .group_by(PartyMember.user_id, PartyMember.profile_id)
            .order_by(func.max(PartyMember.joined_at).desc())
            .limit(CONTACTS_LIMIT * 2)
        )
    ).all()
    seen: set[uuid.UUID] = set()
    out: list[tuple[str, User, str, str]] = []
    blocked = set(
        await db.scalars(select(UserBlock.blocked_id).where(UserBlock.blocker_id == me.user.id))
    )
    blockers = set(
        await db.scalars(select(UserBlock.blocker_id).where(UserBlock.blocked_id == me.user.id))
    )
    for user_id, profile_id, _at in rows:
        if user_id in seen or user_id in blocked or user_id in blockers:
            continue
        seen.add(user_id)
        user = await db.get(User, user_id)
        profile = await db.get(Profile, profile_id)
        if user is None or user.delete_after is not None:
            continue
        out.append(
            (
                account_id(settings, user_id),
                user,
                profile.name if profile else user.display_name,
                profile.avatar if profile else "ember",
            )
        )
        if len(out) >= CONTACTS_LIMIT:
            return out
    for f in await follows.followed_by(db, me.user.id):
        if f.followed_id in seen or f.followed_id in blocked or f.followed_id in blockers:
            continue
        seen.add(f.followed_id)
        user = await db.get(User, f.followed_id)
        if user is None or user.delete_after is not None:
            continue
        out.append((account_id(settings, user.id), user, f.label, f.avatar))
        if len(out) >= CONTACTS_LIMIT:
            break
    return out


# ---- Hosting -----------------------------------------------------------------------------------


def _parse_start(raw: str | None, at: datetime, earliest: timedelta) -> datetime:
    if raw is None:
        return at
    try:
        start = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        start = None
    if start is None or start.tzinfo is None or start < at - earliest or start > at + MAX_AHEAD:
        raise AppError("VALIDATION_ERROR", "Pick a start time in the next 30 days.", 422)
    return max(start, at)


async def _new_code(db: AsyncSession, settings: Settings, party_id: str) -> str:
    await db.execute(
        update(PartyCode)
        .where(PartyCode.party_id == party_id, PartyCode.revoked_at.is_(None))
        .values(revoked_at=now())
    )
    code = codes.generate()
    db.add(
        PartyCode(
            party_id=party_id,
            code_hash=codes.digest(settings.secret_key, code),
            code_sealed=security.encrypt(settings.data_encryption_key, code),
        )
    )
    return code


async def _shared_party(db: AsyncSession, a: uuid.UUID, b: uuid.UUID) -> bool:
    a_parties = select(PartyMember.party_id).where(
        PartyMember.user_id == a, PartyMember.status.in_(("joined", "left"))
    )
    found = await db.scalar(
        select(PartyMember.party_id)
        .where(
            PartyMember.party_id.in_(a_parties),
            PartyMember.user_id == b,
            PartyMember.status.in_(("joined", "left")),
        )
        .limit(1)
    )
    return found is not None


async def _invite_outcome(
    db: AsyncSession, host: User, invitee: User, *, related: bool = False
) -> str | None:
    """How an invite from `host` reaches `invitee` (D-080, D-083): "invite", "request" (a
    Party request they can accept or ignore) or None (stored, but they are never told).

    "Following" means people the invitee follows (D-138), people they have been in a party
    with, and (`related`) members of a group they share, for a party started for that group.
    Others land in Party requests unless the invitee turned requests off; "nobody"
    refuses everyone; blocks either way and unverified or closing accounts get nothing."""
    if invitee.id == host.id or invitee.delete_after is not None:
        return None
    if invitee.email_verified_at is None or await _blocked_pair(db, host.id, invitee.id):
        return None
    privacy = (await user_settings.load(db, invitee.id)).privacy
    if privacy.who_can_invite == "nobody":
        return None
    if (
        privacy.who_can_invite == "everyone"
        or related
        or await follows.follows(db, invitee.id, host.id)
        or await _shared_party(db, host.id, invitee.id)
    ):
        return "invite"
    return "request" if privacy.party_requests else None


@dataclass
class Invited:
    party: Party
    users: list[uuid.UUID]


async def _add_invites(
    db: AsyncSession,
    settings: Settings,
    p: Party,
    me: Me,
    body: Invitees,
    group: list[tuple[User, str]] | None = None,
) -> list[tuple[uuid.UUID, bool]]:
    """Adds the invites; returns the accounts to tell, each with whether theirs is a Party
    request. People the host can't invite are stored like everyone else (the host sees the
    same entry), but nobody is told. `group`: the other members of the group the party is
    for, with the names they joined as."""
    existing = await _invites(db, p.id)
    by_user = {i.user_id for i in existing if i.user_id}
    by_email = {i.email_hash for i in existing if i.email_hash}
    told: list[tuple[uuid.UUID, bool]] = []
    added = 0
    for user, name in group or []:
        if user.id in by_user:
            continue
        outcome = await _invite_outcome(db, me.user, user, related=True)
        db.add(
            PartyInvite(
                party_id=p.id,
                user_id=user.id if outcome else None,
                email_hash=email_digest(settings, f"account:{user.id}"),
                label=name[:64],
                status="pending",
                invited_by=me.user.id,
            )
        )
        by_user.add(user.id)
        added += 1
        if outcome:
            told.append((user.id, False))
    if body.people:
        known = {cid: (user, name) for cid, user, name, _a in await contacts(db, settings, me)}
        for pid in dict.fromkeys(body.people):
            found = known.get(pid)
            if found is None:
                raise AppError(
                    "INVITE_NOT_ALLOWED",
                    "Invite people you follow or have watched with, or invite by email.",
                    403,
                )
            user, name = found
            if user.id in by_user:
                continue
            outcome = await _invite_outcome(db, me.user, user)
            db.add(
                PartyInvite(
                    party_id=p.id,
                    user_id=user.id if outcome else None,
                    email_hash=email_digest(settings, f"account:{user.id}"),
                    label=name[:64],
                    status="request" if outcome == "request" else "pending",
                    invited_by=me.user.id,
                )
            )
            by_user.add(user.id)
            added += 1
            if outcome:
                told.append((user.id, outcome == "request"))
    for raw in dict.fromkeys(e.strip().lower() for e in body.emails):
        if "@" not in raw or len(raw) > 254 or " " in raw:
            raise AppError(
                "VALIDATION_ERROR",
                "Check the email addresses.",
                422,
                details={"fields": {"emails": "Use addresses like name@example.com."}},
            )
        digest = email_digest(settings, raw)
        if digest in by_email:
            continue
        candidate = await db.scalar(select(User).where(User.email == raw))
        outcome = (
            await _invite_outcome(db, me.user, candidate)
            if candidate is not None and candidate.id not in by_user
            else None
        )
        db.add(
            PartyInvite(
                party_id=p.id,
                user_id=candidate.id if outcome and candidate else None,
                email_hash=digest,
                label=mask_email(raw),
                status="request" if outcome == "request" else "pending",
                invited_by=me.user.id,
            )
        )
        by_email.add(digest)
        added += 1
        if outcome and candidate is not None:
            by_user.add(candidate.id)
            told.append((candidate.id, outcome == "request"))
    if body.household and me.user.id not in by_user and not me.profile.kids:
        db.add(
            PartyInvite(
                party_id=p.id,
                user_id=me.user.id,
                email_hash=email_digest(settings, f"household:{me.user.id}"),
                label="Profiles on your account",
                invited_by=me.user.id,
            )
        )
        added += 1
        told.append((me.user.id, False))
    pending = sum(1 for i in existing if i.status in OPEN_INVITE) + added
    if pending > MAX_INVITEES:
        raise AppError("VALIDATION_ERROR", f"Invite up to {MAX_INVITEES} people.", 422)
    return told


def _invite_notice(
    p: Party, title: Title, host_name: str, user_id: uuid.UUID, own: bool, request: bool = False
) -> notices.Notice:
    when = "now" if p.starts_at <= now() + timedelta(minutes=1) else iso(p.starts_at)
    if request:
        # A Party request comes from someone the person doesn't follow: in-app only, never an
        # email, so an address can't be used to send someone mail (D-083).
        return notices.Notice(
            user_id=user_id,
            kind="party_request",
            key=f"party_request:{p.id}",
            title=f"Party request from {host_name}",
            body=title.title,
            href=f"/parties?invite={p.id}",
            party_id=p.id,
            email=None,
            context={"host": host_name, "title": title.title, "when": when},
        )
    return notices.Notice(
        user_id=user_id,
        kind="party_invite",
        key=f"party_invite:{p.id}",
        title=f"{host_name} invited you to a watch party",
        body=title.title,
        href=f"/parties?invite={p.id}",
        party_id=p.id,
        # A household invite reaches profiles on the host's own account: no email to oneself.
        email=None if own else "party_invite",
        context={"host": host_name, "title": title.title, "when": when},
        at=p.starts_at,
    )


def _notices_for(
    p: Party, title: Title, host_name: str, host_id: uuid.UUID, told: list[tuple[uuid.UUID, bool]]
) -> list[notices.Notice]:
    return [
        _invite_notice(p, title, host_name, uid, uid == host_id, request) for uid, request in told
    ]


async def _group_invitees(db: AsyncSession, me: Me, group_id: str) -> list[tuple[User, str]]:
    """The accounts a group party invites: every other member (spec 8.10), at most
    MAX_INVITEES of them, so a large group is refused rather than cut short at random."""
    mates = await follows.group_mates(db, group_id, me.user.id)
    if mates is None:
        raise AppError("GROUP_NOT_FOUND", "That group doesn’t exist or isn’t yours.", 404)
    if len(mates) > MAX_INVITEES:
        raise AppError(
            "GROUP_TOO_LARGE_FOR_PARTY",
            f"A group party invites everyone, up to {MAX_INVITEES} people. "
            "Start a party and invite people by name instead.",
            409,
        )
    users = {
        u.id: u for u in await db.scalars(select(User).where(User.id.in_([m[0] for m in mates])))
    }
    return [(users[uid], name) for uid, name in mates if uid in users]


async def create(
    db: AsyncSession, redis: Redis, settings: Settings, enqueue: Enqueue, me: Me, body: PartyIn
) -> PartyOut:
    if me.profile.kids:
        raise AppError(
            "PARTY_KIDS_CANNOT_HOST", "Kids profiles can join parties but not host.", 403
        )
    await enforce(
        redis, CREATE_LIMIT, str(me.user.id), "You’ve started a lot of parties. Try again later."
    )
    at = now()
    open_hosted = await db.scalar(
        select(func.count())
        .select_from(Party)
        .where(
            Party.host_user_id == me.user.id,
            Party.ended_at.is_(None),
            Party.cancelled_at.is_(None),
            Party.expires_at > at,
        )
    )
    if (open_hosted or 0) >= MAX_OPEN_HOSTED:
        raise AppError("PARTY_LIMIT", f"You can host up to {MAX_OPEN_HOSTED} parties at once.", 409)
    title = await catalogue.require_available(db, body.title_id, me.scope)
    group = await _group_invitees(db, me, body.group_id) if body.group_id else None
    episode_id: str | None = None
    if body.episode_id is not None:
        episode_id = await db.scalar(
            select(Episode.id)
            .join(Season, Season.id == Episode.season_id)
            .where(Episode.id == body.episode_id, Season.title_id == title.id, rule.episode_out(at))
        )
        if episode_id is None:
            raise AppError("EPISODE_NOT_FOUND", "That episode is not part of this title.", 404)
    start = _parse_start(body.starts_at, at, timedelta(minutes=5))
    size = min(body.max_members or settings.party_max_members, settings.party_max_members)
    p = Party(
        id="pt_" + secrets.token_urlsafe(12),
        title_id=title.id,
        episode_id=episode_id,
        host_user_id=me.user.id,
        host_profile_id=me.profile.id,
        starts_at=start,
        expires_at=start,
        locked=False,
        approve_code_joins=False,
        shared_control=False,
        max_members=size,
        video_slots=min(settings.party_video_slots, size),
        position_sec=0.0,
        playing=False,
        playback_at=start,
        extensions={},
        # A party that starts now is announced by its invites; no separate "live" notice.
        live_notified_at=at if start <= at else None,
    )
    p.expires_at = (
        start
        + timedelta(seconds=await _runtime_sec(db, p, title))
        + timedelta(minutes=settings.party_end_grace_minutes)
    )
    db.add(p)
    await db.flush()
    db.add(
        PartyMember(
            party_id=p.id,
            profile_id=me.profile.id,
            user_id=me.user.id,
            role="host",
            status="joined",
            via="host",
        )
    )
    await _new_code(db, settings, p.id)
    people = Invitees(people=body.people, emails=body.emails, household=body.household)
    told = await _add_invites(db, settings, p, me, people, group)
    db.add(PartyReminder(party_id=p.id, user_id=me.user.id))
    _system(p.id, f"{me.profile.name} created the party.", db)
    await record(
        db,
        actor=me.user.id,
        action="party.create",
        target_type="party",
        target_id=p.id,
        details={"title_id": title.id, "invites": len(told), "group_id": body.group_id},
    )
    await db.commit()
    await notices.send(
        db,
        settings,
        enqueue,
        _notices_for(p, title, me.profile.name, me.user.id, told),
    )
    await extensions.created(p)
    return await view(db, redis, settings, p, "host", me)


def _system(party_id: str, text: str, db: AsyncSession) -> PartyMessage:
    message = PartyMessage(
        id="pm_" + secrets.token_urlsafe(12),
        party_id=party_id,
        kind="system",
        body=text[:500],
        created_at=now(),
    )
    db.add(message)
    return message


async def announce(redis: Redis, settings: Settings, message: PartyMessage) -> None:
    await emit(
        redis,
        settings,
        message.party_id,
        {
            "type": "chat",
            "message": {
                "id": message.id,
                "party_id": message.party_id,
                "kind": "system",
                "author": None,
                "text": message.body,
                "reply_to": None,
                "created_at": iso(message.created_at),
            },
        },
    )


async def patch(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, body: PartyPatch
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    messages: list[PartyMessage] = []
    for key in ("locked", "approve_code_joins", "shared_control"):
        value = getattr(body, key)
        if value is not None:
            setattr(p, key, value)
    if body.locked is not None:
        messages.append(
            _system(
                p.id,
                "The host locked the party." if body.locked else "The host unlocked the party.",
                db,
            )
        )
    if body.starts_at is not None:
        if status_of(p, now()) != "scheduled":
            raise AppError("PARTY_STARTED", "The party has started; its time cannot change.", 409)
        title = await db.get(Title, p.title_id)
        assert title is not None
        start = _parse_start(body.starts_at, now(), timedelta(minutes=1))
        runtime = await _runtime_sec(db, p, title)
        p.starts_at = start
        p.expires_at = start + timedelta(seconds=runtime, minutes=settings.party_end_grace_minutes)
        p.position_sec, p.playing, p.playback_at = 0.0, False, start
        p.live_notified_at = now() if start <= now() else None
        await db.execute(
            update(PartyReminder).where(PartyReminder.party_id == p.id).values(sent_at=None)
        )
        messages.append(_system(p.id, "The host changed the start time.", db))
    await db.commit()
    for m in messages:
        await announce(redis, settings, m)
    await changed(redis, settings, p.id, "settings")
    return await view(db, redis, settings, p, role, me)


async def invite(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    enqueue: Enqueue,
    me: Me,
    party_id: str,
    body: Invitees,
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    await enforce(
        redis, INVITE_LIMIT, str(me.user.id), "You’ve sent a lot of invites. Try again later."
    )
    told = await _add_invites(db, settings, p, me, body)
    await db.commit()
    title = await db.get(Title, p.title_id)
    assert title is not None
    await notices.send(
        db,
        settings,
        enqueue,
        _notices_for(p, title, me.profile.name, me.user.id, told),
    )
    return await view(db, redis, settings, p, role, me)


async def regenerate(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    await _new_code(db, settings, p.id)
    await record(
        db, actor=me.user.id, action="party.code_regenerate", target_type="party", target_id=p.id
    )
    await db.commit()
    return await view(db, redis, settings, p, role, me)


async def _member(
    db: AsyncSession,
    settings: Settings,
    p: Party,
    person: str,
    statuses: tuple[str, ...] = ("joined",),
) -> PartyMember:
    for m in await _members(db, p.id):
        if m.status in statuses and hmac.compare_digest(person_id(settings, m.profile_id), person):
            return m
    raise AppError("MEMBER_NOT_FOUND", "That person is not in the party.", 404)


async def _hand_over(db: AsyncSession, p: Party, new: PartyMember, old: PartyMember | None) -> None:
    if old is not None:
        old.role = "member"
    new.role = "host"
    p.host_user_id, p.host_profile_id = new.user_id, new.profile_id


async def transfer(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, member: str
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    target = await _member(db, settings, p, member)
    if target.profile_id == me.profile.id:
        raise AppError("VALIDATION_ERROR", "You are the host already.", 422)
    profile = await db.get(Profile, target.profile_id)
    if profile is None or profile.kids:
        raise AppError(
            "PARTY_KIDS_CANNOT_HOST", "Kids profiles can join parties but not host.", 403
        )
    mine = await db.get(PartyMember, (p.id, me.profile.id))
    await _hand_over(db, p, target, mine)
    message = _system(p.id, f"{profile.name} is the host now.", db)
    await record(db, actor=me.user.id, action="party.transfer", target_type="party", target_id=p.id)
    await db.commit()
    await announce(redis, settings, message)
    await changed(redis, settings, p.id, "host")
    return await view(db, redis, settings, p, "member", me)


async def finish(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    p: Party,
    kind: str,
    actor: uuid.UUID | None,
    enqueue: Enqueue | None = None,
    text: str | None = None,
) -> None:
    """Ends (or cancels) the party: codes stop working, open invites lapse, the recap is kept,
    the call room closes. Commits."""
    at = now()
    if kind == "cancel":
        p.cancelled_at = at
    else:
        p.ended_at = min(at, p.expires_at) if p.ended_at is None else p.ended_at
        p.playing = False
    await db.execute(
        update(PartyCode)
        .where(PartyCode.party_id == p.id, PartyCode.revoked_at.is_(None))
        .values(revoked_at=at)
    )
    lapsed = list(
        await db.scalars(
            select(PartyInvite.user_id).where(
                PartyInvite.party_id == p.id,
                PartyInvite.status == "pending",
                PartyInvite.user_id.is_not(None),
            )
        )
    )
    await db.execute(
        update(PartyInvite)
        .where(PartyInvite.party_id == p.id, PartyInvite.status.in_(OPEN_INVITE))
        .values(status="lapsed")
    )
    await db.execute(
        update(PartyMember)
        .where(PartyMember.party_id == p.id, PartyMember.status == "pending")
        .values(status="left", left_at=at)
    )
    if kind != "cancel":
        p.recap = (await _recap(db, redis, settings, p)).model_dump()
    message = _system(
        p.id,
        text or ("The party was cancelled." if kind == "cancel" else "The party has ended."),
        db,
    )
    await record(db, actor=actor, action=f"party.{kind}", target_type="party", target_id=p.id)
    await db.commit()
    await announce(redis, settings, message)
    await changed(redis, settings, p.id, "ended" if kind != "cancel" else "cancelled")
    await presence.forget(redis, p.id)
    await extensions.finished(p)
    from app.modules.parties import call  # the call layer imports this module

    await call.close_room(settings, p.id)
    if kind == "cancel" and enqueue is not None:
        title = await db.get(Title, p.title_id)
        host = await db.get(Profile, p.host_profile_id)
        joined = list(
            await db.scalars(
                select(PartyMember.user_id).where(
                    PartyMember.party_id == p.id, PartyMember.user_id != p.host_user_id
                )
            )
        )
        told = [u for u in dict.fromkeys([*joined, *lapsed]) if u and u != p.host_user_id]
        host_name = host.name if host else "The host"
        await notices.send(
            db,
            settings,
            enqueue,
            [
                notices.Notice(
                    user_id=uid,
                    kind="party_cancelled",
                    key=f"party_cancelled:{p.id}",
                    title=f"{host_name} cancelled the watch party",
                    body=title.title if title else "Watch party",
                    href="/parties",
                    party_id=p.id,
                    email="party_cancelled",
                    context={
                        "host": host_name,
                        "title": title.title if title else "the film",
                        "when": iso(p.starts_at),
                    },
                    at=p.starts_at,
                )
                for uid in told
            ],
        )


async def end_or_cancel(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    enqueue: Enqueue,
    me: Me,
    party_id: str,
    kind: str,
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    status = status_of(p, now())
    if kind == "cancel" and status != "scheduled":
        raise AppError(
            "PARTY_STARTED", "A party that has started can be ended, not cancelled.", 409
        )
    if kind == "end" and status != "live":
        raise AppError("PARTY_NOT_LIVE", "Only a live party can be ended.", 409)
    await finish(
        db,
        redis,
        settings,
        p,
        kind,
        me.user.id,
        enqueue,
        "The host ended the party." if kind == "end" else None,
    )
    return await view(db, redis, settings, p, role, me)


async def remove(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, member: str
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    target = await _member(db, settings, p, member, ("joined", "pending"))
    if target.profile_id == me.profile.id:
        raise AppError("VALIDATION_ERROR", "Hand the party to someone else, or end it.", 422)
    profile = await db.get(Profile, target.profile_id)
    target.status, target.left_at = "removed", now()
    # The account is out of this party: its open invite lapses and the code won't let it back.
    await db.execute(
        update(PartyInvite)
        .where(PartyInvite.party_id == p.id, PartyInvite.user_id == target.user_id)
        .values(status="lapsed")
    )
    await presence.drop(redis, p.id, str(target.profile_id))
    name = profile.name if profile else "someone"
    message = _system(p.id, f"The host removed {name}.", db)
    await record(
        db,
        actor=me.user.id,
        action="party.remove",
        target_type="party",
        target_id=p.id,
        details={"profile": str(target.profile_id)},
    )
    await db.commit()
    await announce(redis, settings, message)
    await changed(redis, settings, p.id, "removed", person_id(settings, target.profile_id))
    from app.modules.parties import call

    await call.kick(settings, p.id, person_id(settings, target.profile_id))
    return await view(db, redis, settings, p, role, me)


async def set_muted(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    party_id: str,
    member: str,
    muted: bool,
) -> PartyOut:
    """Mutes someone in the party chat (the call has its own mute, call.host_mute)."""
    p, role = await find(db, party_id, me)
    _require_host(role)
    target = await _member(db, settings, p, member)
    if target.profile_id == me.profile.id:
        raise AppError("VALIDATION_ERROR", "You can’t mute yourself.", 422)
    target.muted = muted
    await record(
        db,
        actor=me.user.id,
        action="party.chat_mute" if muted else "party.chat_unmute",
        target_type="party",
        target_id=p.id,
    )
    await db.commit()
    await changed(redis, settings, p.id, "muted", person_id(settings, target.profile_id))
    return await view(db, redis, settings, p, role, me)


async def _capacity_left(db: AsyncSession, p: Party) -> int:
    taken = await db.scalar(
        select(func.count())
        .select_from(PartyMember)
        .where(PartyMember.party_id == p.id, PartyMember.status.in_(("joined", "pending")))
    )
    return p.max_members - (taken or 0)


async def answer_request(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    party_id: str,
    member: str,
    approve: bool,
) -> PartyOut:
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    try:
        target = await _member(db, settings, p, member, ("pending",))
    except AppError:
        raise AppError("REQUEST_NOT_FOUND", "That request is no longer waiting.", 404) from None
    messages: list[PartyMessage] = []
    if approve:
        target.status, target.joined_at = "joined", now()
        profile = await db.get(Profile, target.profile_id)
        messages.append(
            _system(p.id, f"{profile.name if profile else 'Someone'} joined with the code.", db)
        )
    else:
        target.status, target.left_at = "left", now()
    await record(
        db,
        actor=me.user.id,
        action="party.request_" + ("approve" if approve else "decline"),
        target_type="party",
        target_id=p.id,
    )
    await db.commit()
    for m in messages:
        await announce(redis, settings, m)
    await changed(redis, settings, p.id, "members", person_id(settings, target.profile_id))
    return await view(db, redis, settings, p, role, me)


async def watch_again(
    db: AsyncSession, redis: Redis, settings: Settings, enqueue: Enqueue, me: Me, party_id: str
) -> PartyOut:
    p, _role = await find(db, party_id, me)
    if status_of(p, now()) != "ended":
        raise AppError("PARTY_NOT_ENDED", "Watch again once this party has ended.", 409)
    members = [m for m in await _members(db, p.id) if m.status in ("joined", "left")]
    known = {user.id: cid for cid, user, _n, _a in await contacts(db, settings, me)}
    people = [known[m.user_id] for m in members if m.user_id in known]
    household = any(m.user_id == me.user.id and m.profile_id != me.profile.id for m in members)
    return await create(
        db,
        redis,
        settings,
        enqueue,
        me,
        PartyIn(
            title_id=p.title_id,
            episode_id=p.episode_id,
            starts_at=None,
            people=list(dict.fromkeys(people))[:MAX_INVITEES],
            household=household,
        ),
    )


# ---- Joining -----------------------------------------------------------------------------------


async def _check_joinable(db: AsyncSession, p: Party, me: Me) -> None:
    await catalogue.require_available(db, p.title_id, me.scope)
    if await _capacity_left(db, p) <= 0:
        raise AppError("PARTY_FULL", f"This party is full ({p.max_members} people).", 409)


async def _join_row(db: AsyncSession, p: Party, me: Me, status: str, via: str) -> PartyMember:
    row = await db.get(PartyMember, (p.id, me.profile.id))
    if row is None:
        row = PartyMember(
            party_id=p.id,
            profile_id=me.profile.id,
            user_id=me.user.id,
            role="member",
            status=status,
            via=via,
            joined_at=now(),
        )
        db.add(row)
    else:
        row.status, row.via, row.joined_at, row.left_at = status, via, now(), None
        if row.role == "host" and p.host_profile_id != row.profile_id:
            row.role = "member"
    return row


async def accept(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str
) -> PartyOut:
    p, role = await find(db, party_id, me)
    if role in ("host", "member") and status_of(p, now()) != "ended":
        return await view(db, redis, settings, p, role, me)
    if role != "invited":
        raise AppError("INVITE_CLOSED", "This invite is no longer open.", 409)
    _require_open(p)
    if p.locked:
        raise AppError("PARTY_LOCKED", "The host has locked this party.", 403)
    await _check_joinable(db, p, me)
    invite_row = await db.scalar(
        select(PartyInvite).where(
            PartyInvite.party_id == p.id,
            PartyInvite.user_id == me.user.id,
            PartyInvite.status.in_(OPEN_INVITE),
        )
    )
    assert invite_row is not None
    via = "request" if invite_row.status == "request" else "invite"
    # A household invite stays open for the account's other profiles.
    if me.user.id != p.host_user_id:
        invite_row.status = "accepted"
    await _join_row(db, p, me, "joined", "invite")
    if await db.get(PartyReminder, (p.id, me.user.id)) is None:
        db.add(PartyReminder(party_id=p.id, user_id=me.user.id))
    message = _system(p.id, f"{me.profile.name} accepted the invite.", db)
    await notices.read_for_party(db, me.user.id, p.id)
    await record(
        db,
        actor=me.user.id,
        action="party.join",
        target_type="party",
        target_id=p.id,
        details={"via": via},
    )
    await db.commit()
    await announce(redis, settings, message)
    await changed(redis, settings, p.id, "members")
    return await view(db, redis, settings, p, "member", me)


async def decline(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str
) -> None:
    p, role = await find(db, party_id, me)
    if role != "invited":
        raise AppError("INVITE_CLOSED", "This invite is no longer open.", 409)
    if me.user.id != p.host_user_id:
        await db.execute(
            update(PartyInvite)
            .where(
                PartyInvite.party_id == p.id,
                PartyInvite.user_id == me.user.id,
                PartyInvite.status.in_(OPEN_INVITE),
            )
            .values(status="declined")
        )
    await db.execute(
        update(PartyReminder)
        .where(PartyReminder.party_id == p.id)
        .where(PartyReminder.user_id == me.user.id)
        .values(sent_at=now())
    )
    await notices.read_for_party(db, me.user.id, p.id)
    await db.commit()


async def _code_failure(redis: Redis, settings: Settings, user_id: uuid.UUID) -> None:
    key = f"party:codefail:{user_id}"
    pipe = redis.pipeline(transaction=False)
    pipe.incr(key)
    pipe.expire(key, settings.party_code_lock_minutes * 60, nx=True)
    await pipe.execute()


async def _code_locked(redis: Redis, settings: Settings, user_id: uuid.UUID) -> None:
    key = f"party:codefail:{user_id}"
    raw = await redis.get(key)
    if raw is not None and int(raw) >= settings.party_code_failures:
        wait = max(1, -(-max(int(await redis.ttl(key)), 1) // 60))
        raise AppError(
            "PARTY_CODE_LOCKED",
            f"Too many tries. Try again in {wait} minute{'s' if wait != 1 else ''}.",
            429,
            details={"retry_after_sec": wait * 60},
        )


async def join_with_code(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    raw_code: str,
    ip: str,
) -> JoinOut:
    """One answer for every kind of bad code (unknown, regenerated, ended, removed), with a
    lockout per account and a limit per IP address, so codes cannot be enumerated."""
    if me.profile.kids:
        raise AppError(
            "PARTY_KIDS_INVITE_ONLY",
            "Kids profiles join parties from invites on this account.",
            403,
        )
    await _code_locked(redis, settings, me.user.id)
    ip_limit = Limit("party_code_ip", settings.party_code_ip_attempts, CODE_IP_WINDOW_SECONDS)
    allowed, retry = await hit(redis, ip_limit, ip)
    if not allowed:
        raise AppError(
            "PARTY_CODE_LOCKED",
            "Too many tries. Try again in a few minutes.",
            429,
            details={"retry_after_sec": retry},
        )

    async def invalid() -> AppError:
        await _code_failure(redis, settings, me.user.id)
        return AppError(*CODE_INVALID)

    code = codes.normalise(raw_code)
    if code is None:
        raise await invalid()
    found = await db.scalar(
        select(PartyCode).where(
            PartyCode.code_hash == codes.digest(settings.secret_key, code),
            PartyCode.revoked_at.is_(None),
        )
    )
    p = await db.get(Party, found.party_id) if found else None
    if p is None or not is_open(p, now()):
        raise await invalid()
    members = await _members(db, p.id)
    if any(m.user_id == me.user.id and m.status == "removed" for m in members):
        raise await invalid()
    if await _blocked_pair(db, me.user.id, p.host_user_id):
        raise await invalid()
    mine = next((m for m in members if m.profile_id == me.profile.id), None)
    if mine is not None and mine.status == "joined":
        await redis.delete(f"party:codefail:{me.user.id}")
        return JoinOut(party=await view(db, redis, settings, p, mine.role, me), status="joined")
    if mine is not None and mine.status == "pending":
        return JoinOut(party=await view(db, redis, settings, p, "pending", me), status="pending")
    if p.locked:
        raise AppError("PARTY_LOCKED", "The host has locked this party.", 403)
    await _check_joinable(db, p, me)
    await redis.delete(f"party:codefail:{me.user.id}")
    status = "pending" if p.approve_code_joins else "joined"
    await _join_row(db, p, me, status, "code")
    message = None
    if status == "joined":
        await db.execute(
            update(PartyInvite)
            .where(
                PartyInvite.party_id == p.id,
                PartyInvite.user_id == me.user.id,
                PartyInvite.status.in_(OPEN_INVITE),
                PartyInvite.user_id != p.host_user_id,
            )
            .values(status="accepted")
        )
        message = _system(p.id, f"{me.profile.name} joined with the code.", db)
    await record(
        db,
        actor=me.user.id,
        action="party.join" if status == "joined" else "party.join_request",
        target_type="party",
        target_id=p.id,
        details={"via": "code"},
    )
    await db.commit()
    if message is not None:
        await announce(redis, settings, message)
    await changed(redis, settings, p.id, "members")
    return JoinOut(
        party=await view(db, redis, settings, p, "member" if status == "joined" else "pending", me),
        status=status,
    )


async def set_reminder(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, on: bool
) -> PartyOut:
    p, role = await find(db, party_id, me)
    row = await db.get(PartyReminder, (p.id, me.user.id))
    if on and row is None:
        db.add(PartyReminder(party_id=p.id, user_id=me.user.id))
    elif not on and row is not None:
        await db.delete(row)
    await db.commit()
    return await view(db, redis, settings, p, role, me)


async def leave(db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str) -> None:
    p, role = await find(db, party_id, me)
    if role not in ("host", "member", "pending") or status_of(p, now()) == "ended":
        return
    mine = await db.get(PartyMember, (p.id, me.profile.id))
    if mine is None:
        return
    mine.status, mine.left_at = "left", now()
    await presence.drop(redis, p.id, str(me.profile.id))
    message = _system(p.id, f"{me.profile.name} left.", db)
    await db.commit()
    await announce(redis, settings, message)
    if role == "host":
        await settle(db, redis, settings, p.id)
    else:
        await changed(redis, settings, p.id, "members")
        await settle(db, redis, settings, p.id)


async def settle(db: AsyncSession, redis: Redis, settings: Settings, party_id: str) -> str | None:
    """Moves the host role on when the host is gone, and ends a party nobody is left in.
    Returns what happened ('host', 'ended' or None)."""
    if not await presence.lock(redis, party_id):
        return None
    p = await db.get(Party, party_id)
    if p is None or not is_open(p, now()):
        return None
    await db.refresh(p)
    joined = [m for m in await _members(db, p.id) if m.status == "joined"]
    online = await presence.online(redis, p.id, settings.party_presence_stale_seconds)
    seen = await presence.ever_seen(redis, p.id)
    if not joined or (status_of(p, now()) == "live" and not online and seen is not None):
        # Nobody is left (or, once the party has had people in the room, nobody has been
        # back for the stale period): it ends cleanly.
        if status_of(p, now()) == "scheduled" and joined:
            return None
        await finish(db, redis, settings, p, "end", None, text="Everyone left; the party ended.")
        return "ended"
    host = next((m for m in joined if m.role == "host"), None)
    if host is not None:
        member = str(host.profile_id)
        # The host is here, or nobody is (nothing to hand over), or the host has not opened
        # the room yet: the role stays.
        if member in online or not online:
            return None
        if await presence.last_seen(redis, p.id, member) is None:
            return None
    profiles = await _people(db, {m.profile_id for m in joined})
    candidates = [
        m
        for m in joined
        if m.role != "host" and profiles.get(m.profile_id) and not profiles[m.profile_id].kids
    ]
    present = [m for m in candidates if str(m.profile_id) in online]
    # Longest present first (presence order), then whoever joined first.
    order = {pid: i for i, pid in enumerate(online)}
    present.sort(key=lambda m: order.get(str(m.profile_id), 0))
    ranked = present or sorted(candidates, key=lambda m: m.joined_at)
    pick = ranked[0] if ranked else None
    if pick is None:
        if host is None:
            # The host left and nobody who may host is in the party.
            await finish(
                db, redis, settings, p, "end", None, text="The host left; the party ended."
            )
            return "ended"
        return None
    await _hand_over(db, p, pick, host)
    profile = profiles[pick.profile_id]
    message = _system(p.id, f"{profile.name} is the host now.", db)
    await record(db, actor=None, action="party.host_auto", target_type="party", target_id=p.id)
    await db.commit()
    await announce(redis, settings, message)
    await changed(redis, settings, p.id, "host")
    return "host"


# ---- Playback ----------------------------------------------------------------------------------


async def set_playback(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    party_id: str,
    position: float,
    playing: bool,
) -> PartyPlayback:
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    _require_open(p)
    if role != "host" and not p.shared_control:
        raise AppError("PARTY_HOST_ONLY", "The host controls playback.", 403)
    await enforce(redis, PLAYBACK_LIMIT, str(me.user.id))
    title = await db.get(Title, p.title_id)
    assert title is not None
    runtime = await _runtime_sec(db, p, title)
    at = now()
    p.position_sec = round(min(position, runtime), 3)
    p.playing = playing
    p.playback_at = at
    if status_of(p, at) == "scheduled":
        # Pressing play early starts the party now.
        p.starts_at = at
        p.expires_at = at + timedelta(seconds=runtime, minutes=settings.party_end_grace_minutes)
    await db.commit()
    playback = PartyPlayback(position_sec=p.position_sec, playing=playing, updated_at=iso(at))
    await emit(
        redis,
        settings,
        p.id,
        {
            "type": "sync",
            "playback": playback.model_dump(),
            "by": person_id(settings, me.profile.id),
            "server_time": iso(at),
        },
    )
    return playback


# ---- Recap -------------------------------------------------------------------------------------


async def _recap(db: AsyncSession, redis: Redis, settings: Settings, p: Party) -> PartyRecap:
    members = [m for m in await _members(db, p.id) if m.status in ("joined", "left")]
    profiles = await _people(db, {m.profile_id for m in members})
    totals, peak = await presence.reaction_totals(redis, p.id)
    chats = list(
        await db.scalars(
            select(PartyMessage)
            .where(
                PartyMessage.party_id == p.id,
                PartyMessage.kind == "chat",
                PartyMessage.status == "visible",
                PartyMessage.profile_id.is_not(None),
            )
            .order_by(PartyMessage.created_at.desc())
            .limit(3)
        )
    )
    authors = await _people(db, {c.profile_id for c in chats if c.profile_id})
    return PartyRecap(
        attendees=[_person(settings, profiles.get(m.profile_id), m.profile_id) for m in members],
        top_reactions=[
            ReactionCount(emoji=e, count=c)
            for e, c in sorted(totals.items(), key=lambda kv: -kv[1])[:3]
        ],
        highlights=[
            Highlight(
                author=_person(settings, authors.get(c.profile_id), c.profile_id), text=c.body[:200]
            )
            for c in reversed(chats)
            if c.profile_id
        ],
        peak_moment_sec=peak if peak is not None else 0,
    )


# ---- Beat: reminders, "live" notices, expiry and presence sweep --------------------------------


async def tick(
    db: AsyncSession, redis: Redis, settings: Settings, enqueue: Enqueue
) -> dict[str, int]:
    at = now()
    counts = {"reminded": 0, "live": 0, "ended": 0, "host": 0}
    due = list(
        await db.execute(
            select(PartyReminder, Party)
            .join(Party, Party.id == PartyReminder.party_id)
            .where(
                PartyReminder.sent_at.is_(None),
                Party.cancelled_at.is_(None),
                Party.live_notified_at.is_(None),
                Party.ended_at.is_(None),
                Party.starts_at <= at + REMINDER_AHEAD,
                Party.starts_at > at - timedelta(minutes=1),
            )
            .limit(500)
        )
    )
    sends: list[notices.Notice] = []
    for reminder, p in due:
        reminder.sent_at = at
        title = await db.get(Title, p.title_id)
        name = title.title if title else "Your watch party"
        sends.append(
            notices.Notice(
                user_id=reminder.user_id,
                kind="party_reminder",
                key=f"party_reminder:{p.id}",
                title=f"{name} starts soon",
                body="The watch party starts in about 10 minutes.",
                href=f"/parties/{p.id}",
                party_id=p.id,
                email="party_reminder",
                context={"title": name, "when": iso(p.starts_at)},
            )
        )
    counts["reminded"] = len(sends)
    live = list(
        await db.scalars(
            select(Party)
            .where(
                Party.live_notified_at.is_(None),
                Party.cancelled_at.is_(None),
                Party.ended_at.is_(None),
                Party.starts_at <= at,
                Party.expires_at > at,
            )
            .limit(200)
        )
    )
    for p in live:
        p.live_notified_at = at
        title = await db.get(Title, p.title_id)
        host = await db.get(Profile, p.host_profile_id)
        host_name = host.name if host else "Your host"
        members = set(
            await db.scalars(
                select(PartyMember.user_id).where(
                    PartyMember.party_id == p.id, PartyMember.status == "joined"
                )
            )
        )
        invited = set(
            await db.scalars(
                select(PartyInvite.user_id).where(
                    PartyInvite.party_id == p.id,
                    PartyInvite.status == "pending",
                    PartyInvite.user_id.is_not(None),
                )
            )
        )
        for uid in (members | invited) - {p.host_user_id}:
            if uid is None:
                continue
            sends.append(
                notices.Notice(
                    user_id=uid,
                    kind="party_live",
                    key=f"party_live:{p.id}",
                    title=f"{host_name}’s watch party is live",
                    body=title.title if title else "Watch party",
                    href=f"/parties/{p.id}",
                    party_id=p.id,
                    email="party_live",
                    context={"host": host_name, "title": title.title if title else "the film"},
                )
            )
        counts["live"] += 1
    await db.commit()
    if sends:
        await notices.send(db, settings, enqueue, sends)
    expired = list(
        await db.scalars(
            select(Party)
            .where(Party.ended_at.is_(None), Party.cancelled_at.is_(None), Party.expires_at <= at)
            .limit(200)
        )
    )
    for p in expired:
        await finish(db, redis, settings, p, "end", None, text="The party has ended.")
        counts["ended"] += 1
    running = list(
        await db.scalars(
            select(Party.id)
            .where(
                Party.ended_at.is_(None),
                Party.cancelled_at.is_(None),
                Party.starts_at <= at,
                Party.expires_at > at,
            )
            .limit(1000)
        )
    )
    for party_id in running:
        outcome = await settle(db, redis, settings, party_id)
        if outcome == "ended":
            counts["ended"] += 1
        elif outcome == "host":
            counts["host"] += 1
    return counts

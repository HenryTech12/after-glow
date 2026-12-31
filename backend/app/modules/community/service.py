"""Community rules (spec 8.10, D-135 to D-140).

- Accounts with a profile only, and never kids profiles. Guests may find public groups and read
  their cards, nothing more (spec 8.2). Writing needs a confirmed email, an account that isn't
  closing, and no moderator posting pause (one pause covers circles, parties and groups).
- Public groups can be read by any account; private ones by members only: anyone else gets
  GROUP_NOT_FOUND, as for a group that does not exist. A private group is joined only with its
  invite link; owners and admins see the link and can replace it.
- Owners and admins remove posts and members; only the owner changes roles; the owner hands
  over before leaving.
- Blocked people's posts and replies are hidden; muted people's posts are folded. A title (a
  movie card, the shared watchlist, a group's cover) is shown only to people who may watch it.
- People are named by an opaque id (the parties' account id), never the account's own.
"""

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import delete, func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import security
from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.audit import service as audit
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Title
from app.modules.circles import filters, words
from app.modules.circles import service as circles
from app.modules.circles.models import UserBlock
from app.modules.community.models import (
    CommunityGroup,
    CommunityReport,
    Follow,
    GroupDebateReply,
    GroupDebateVote,
    GroupMember,
    GroupPollVote,
    GroupPost,
    GroupWatchItem,
    TitleRating,
    TitleReview,
    UserMute,
)
from app.modules.community.schemas import (
    CardTitle,
    DebateOut,
    FollowedPerson,
    GroupIn,
    GroupOut,
    MemberOut,
    ModerationReport,
    MyReview,
    PersonOut,
    PollOption,
    PollOut,
    PostIn,
    PostOut,
    PostTitle,
    ReplyCounts,
    ReplyIn,
    ReplyOut,
    ReportIn,
    ReportTarget,
    ReviewIn,
    ReviewOut,
    Reviews,
    Safety,
    WatchItemOut,
)
from app.modules.email.service import Enqueue
from app.modules.notifications import service as notices
from app.modules.parties import service as parties
from app.modules.profiles.models import Profile
from app.modules.users.models import User
from app.realtime import bus

# Limits (D-136). Module constants, not settings: they are product rules, not deployment ones.
SLOW_SECONDS = 2
POSTS_PER_HOUR = Limit("community:posts", 60, 3600)
GROUPS_PER_DAY = Limit("community:groups", 10, 86_400)
REVIEWS_PER_HOUR = Limit("community:reviews", 10, 3600)
REPORTS_PER_HOUR = Limit("community:reports", 20, 3600)
FOLLOWS_PER_HOUR = Limit("community:follows", 100, 3600)
MAX_MEMBERS = 500
POSTS_SHOWN = 100
REPLIES_SHOWN = 200
DISCOVER_SHOWN = 50
REVIEWS_PAGE = 20
PEOPLE_SHOWN = 100
BACKLOG = 200


def _now() -> datetime:
    return datetime.now(UTC)


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_urlsafe(12)}"


def channel(group_id: str) -> str:
    return f"group:{group_id}"


def person_id(settings: Settings, user_id: uuid.UUID) -> str:
    return parties.account_id(settings, user_id)


def _invite_hash(settings: Settings, token: str) -> bytes:
    return hmac.new(
        settings.secret_key.encode(), f"group-invite:{token}".encode(), hashlib.sha256
    ).digest()


# ---- Who is asking ------------------------------------------------------------------------


@dataclass
class Me:
    user: User
    profile: Profile
    scope: Scope


def me_of(user: User, profile: Profile, scope: Scope) -> Me:
    if profile.kids:
        raise AppError("COMMUNITY_KIDS", "Community isn't available on kids profiles.", 403)
    return Me(user=user, profile=profile, scope=scope)


async def writer(db: AsyncSession, me: Me) -> None:
    if me.user.email_verified_at is None:
        raise AppError("EMAIL_NOT_VERIFIED", "Confirm your email address to post.", 403)
    if me.user.delete_after is not None:
        raise AppError(
            "ACCOUNT_CLOSING", "Your account is set to be deleted, so you can’t post.", 403
        )
    until = await circles.paused_until(db, me.user.id)
    if until is not None:
        raise AppError(
            "COMMUNITY_PAUSED",
            "A moderator has paused your posting.",
            403,
            details={"until": until.isoformat().replace("+00:00", "Z")},
        )


async def _clean(db: AsyncSession, redis: Redis, settings: Settings, text: str) -> None:
    if not text:
        return
    managed = await words.current(db, redis, settings)
    refusal = filters.check(text, managed.words, managed.phrases)
    if refusal is not None:
        raise AppError(refusal.code, refusal.message.replace(" in circles", " here"), 422)


async def _slow(redis: Redis, user_id: uuid.UUID) -> None:
    key = f"community:slow:{user_id}"
    if not await redis.set(key, "1", nx=True, ex=SLOW_SECONDS):
        raise AppError(
            "SLOW_MODE", "Slow down a little.", 429, details={"retry_after_sec": SLOW_SECONDS}
        )


async def _blocked(db: AsyncSession, user_id: uuid.UUID) -> set[uuid.UUID]:
    return await circles.blocked_by(db, user_id)


async def _muted(db: AsyncSession, user_id: uuid.UUID) -> set[uuid.UUID]:
    return set(await db.scalars(select(UserMute.muted_id).where(UserMute.muter_id == user_id)))


# ---- Titles -------------------------------------------------------------------------------


async def _visible(db: AsyncSession, ids: list[str], scope: Scope) -> dict[str, Any]:
    """Summaries of the titles among `ids` this viewer may watch."""
    if not ids:
        return {}
    allowed = list(
        await db.scalars(
            catalogue.visible_ids(scope, _now()).where(Title.id.in_(list(dict.fromkeys(ids))))
        )
    )
    return await catalogue.summaries(db, allowed, scope)


def _card(summary: Any) -> CardTitle:
    return CardTitle(
        id=summary.id,
        slug=summary.slug,
        title=summary.title,
        artwork=summary.artwork,
        is_new=summary.is_new,
        rating=summary.rating,
    )


async def _visible_title(db: AsyncSession, key: str | None, scope: Scope) -> Any:
    if not key:
        raise AppError("VALIDATION_ERROR", "Choose a title to share.", 422)
    title = await catalogue.find_title(db, key)
    found = (await _visible(db, [title.id], scope)).get(title.id) if title else None
    if found is None:
        raise AppError("TITLE_NOT_FOUND", "That title was not found.", 404)
    return found


async def _fallback_cover(db: AsyncSession, scope: Scope) -> Any:
    """A group whose cover title this viewer can't watch shows the newest title they can."""
    newest = await db.scalar(
        catalogue.visible_ids(scope, _now()).order_by(Title.created_at.desc(), Title.id).limit(1)
    )
    if newest is None:
        raise AppError("CATALOGUE_EMPTY", "The catalogue is empty here.", 503)
    return (await catalogue.summaries(db, [newest], scope))[newest]


# ---- Groups -------------------------------------------------------------------------------


async def _role(db: AsyncSession, group_id: str, user_id: uuid.UUID | None) -> str | None:
    if user_id is None:
        return None
    return await db.scalar(
        select(GroupMember.role).where(
            GroupMember.group_id == group_id, GroupMember.user_id == user_id
        )
    )


async def find_group(
    db: AsyncSession, group_id: str, me: Me | None
) -> tuple[CommunityGroup, str | None]:
    g = await db.get(CommunityGroup, group_id)
    role = await _role(db, group_id, me.user.id if me else None) if g else None
    if g is None or (g.visibility == "private" and role is None):
        raise AppError("GROUP_NOT_FOUND", "That group was not found.", 404)
    return g, role


def require_member(role: str | None) -> str:
    if role is None:
        raise AppError("GROUP_NOT_MEMBER", "Join the group first.", 403)
    return role


def _require_staff(role: str | None) -> str:
    if require_member(role) == "member":
        raise AppError("GROUP_ADMIN_ONLY", "Only owners and admins can do that.", 403)
    return role or ""


def _member_person(settings: Settings, m: GroupMember) -> PersonOut:
    return PersonOut(id=person_id(settings, m.user_id), name=m.name, avatar=m.avatar)


async def _groups_out(
    db: AsyncSession, settings: Settings, groups: list[CommunityGroup], me: Me | None, scope: Scope
) -> list[GroupOut]:
    if not groups:
        return []
    ids = [g.id for g in groups]
    members = list(
        await db.scalars(
            select(GroupMember)
            .where(GroupMember.group_id.in_(ids))
            .order_by(GroupMember.joined_at, GroupMember.user_id)
        )
    )
    by_group: dict[str, list[GroupMember]] = {i: [] for i in ids}
    for m in members:
        by_group[m.group_id].append(m)
    covers = await _visible(db, [g.cover_title_id for g in groups if g.cover_title_id], scope)
    fallback = None
    out = []
    for g in groups:
        listed = by_group[g.id]
        role = next((m.role for m in listed if me and m.user_id == me.user.id), None)
        cover = covers.get(g.cover_title_id or "")
        if cover is None:
            fallback = fallback or await _fallback_cover(db, scope)
            cover = fallback
        out.append(
            GroupOut(
                id=g.id,
                name=g.name,
                description=g.description,
                visibility="public" if g.visibility == "public" else "private",
                role=role,
                members_count=len(listed),
                members_preview=[_member_person(settings, m) for m in listed[:5]],
                cover=_card(cover),
                invite_path=(
                    f"/groups/join/{g.id}."
                    f"{security.decrypt(settings.data_encryption_key, g.invite_sealed)}"
                    if role in ("owner", "admin")
                    else None
                ),
                created_at=g.created_at,
            )
        )
    return out


async def group_out(
    db: AsyncSession, settings: Settings, g: CommunityGroup, me: Me | None, scope: Scope
) -> GroupOut:
    return (await _groups_out(db, settings, [g], me, scope))[0]


async def list_groups(
    db: AsyncSession, settings: Settings, kind: str, me: Me | None, scope: Scope
) -> list[GroupOut]:
    if kind == "mine":
        if me is None:
            raise AppError("UNAUTHENTICATED", "Sign in to see your groups.", 401)
        groups = list(
            await db.scalars(
                select(CommunityGroup)
                .join(GroupMember, GroupMember.group_id == CommunityGroup.id)
                .where(GroupMember.user_id == me.user.id)
                .order_by(GroupMember.joined_at.desc())
            )
        )
    else:
        stmt = select(CommunityGroup).where(CommunityGroup.visibility == "public")
        if me is not None:
            mine = select(GroupMember.group_id).where(GroupMember.user_id == me.user.id)
            stmt = stmt.where(CommunityGroup.id.not_in(mine))
        groups = list(
            await db.scalars(stmt.order_by(CommunityGroup.created_at.desc()).limit(DISCOVER_SHOWN))
        )
    return await _groups_out(db, settings, groups, me, scope)


def _new_invite(settings: Settings, g: CommunityGroup) -> None:
    token = secrets.token_urlsafe(18)
    g.invite_hash = _invite_hash(settings, token)
    g.invite_sealed = security.encrypt(settings.data_encryption_key, token)


async def create_group(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, body: GroupIn
) -> GroupOut:
    await writer(db, me)
    await enforce(redis, GROUPS_PER_DAY, str(me.user.id), "You’ve started a lot of groups today.")
    await _clean(db, redis, settings, f"{body.name}\n{body.description}")
    cover = await _visible_title(db, body.cover_title_id, me.scope) if body.cover_title_id else None
    g = CommunityGroup(
        id=_id("grp"),
        name=body.name,
        description=body.description,
        visibility=body.visibility,
        cover_title_id=cover.id if cover else None,
        created_by=me.user.id,
        created_at=_now(),
    )
    _new_invite(settings, g)
    db.add(g)
    await db.flush()
    db.add(_membership(g.id, me, "owner"))
    await db.commit()
    return await group_out(db, settings, g, me, me.scope)


def _membership(group_id: str, me: Me, role: str) -> GroupMember:
    return GroupMember(
        group_id=group_id,
        user_id=me.user.id,
        profile_id=me.profile.id,
        name=me.profile.name,
        avatar=me.profile.avatar,
        role=role,
        joined_at=_now(),
    )


async def join(
    db: AsyncSession, settings: Settings, me: Me, group_id: str, token: str | None
) -> GroupOut:
    if me.user.delete_after is not None:
        raise AppError("ACCOUNT_CLOSING", "Your account is set to be deleted.", 403)
    g = await db.get(CommunityGroup, group_id)
    if g is None:
        raise AppError("GROUP_NOT_FOUND", "That group was not found.", 404)
    role = await _role(db, g.id, me.user.id)
    if role is None:
        if g.visibility == "private" and not (
            token and hmac.compare_digest(_invite_hash(settings, token), g.invite_hash)
        ):
            raise AppError("GROUP_INVITE_INVALID", "This invite link is not valid any more.", 404)
        count = await db.scalar(
            select(func.count()).select_from(GroupMember).where(GroupMember.group_id == g.id)
        )
        if (count or 0) >= MAX_MEMBERS:
            raise AppError("GROUP_FULL", "This group is full.", 409)
        db.add(_membership(g.id, me, "member"))
        await db.commit()
    return await group_out(db, settings, g, me, me.scope)


async def leave(db: AsyncSession, me: Me, group_id: str) -> None:
    g, role = await find_group(db, group_id, me)
    if require_member(role) == "owner":
        raise AppError("OWNER_CANNOT_LEAVE", "Make someone else the owner before you leave.", 409)
    await db.execute(
        delete(GroupMember).where(GroupMember.group_id == g.id, GroupMember.user_id == me.user.id)
    )
    await db.commit()


async def regenerate_invite(
    db: AsyncSession, settings: Settings, me: Me, group_id: str
) -> GroupOut:
    g, role = await find_group(db, group_id, me)
    _require_staff(role)
    _new_invite(settings, g)
    await db.commit()
    return await group_out(db, settings, g, me, me.scope)


async def members(db: AsyncSession, settings: Settings, me: Me, group_id: str) -> list[MemberOut]:
    g, _ = await find_group(db, group_id, me)
    rows = await db.scalars(
        select(GroupMember)
        .where(GroupMember.group_id == g.id)
        .order_by(GroupMember.joined_at, GroupMember.user_id)
    )
    return [
        MemberOut(
            **_member_person(settings, m).model_dump(),
            role=m.role,
            you=m.user_id == me.user.id,
        )
        for m in rows
    ]


async def _member_by_person(
    db: AsyncSession, settings: Settings, group_id: str, person: str
) -> GroupMember:
    for m in await db.scalars(select(GroupMember).where(GroupMember.group_id == group_id)):
        if hmac.compare_digest(person_id(settings, m.user_id), person):
            return m
    raise AppError("MEMBER_NOT_FOUND", "That member was not found.", 404)


async def set_role(
    db: AsyncSession, settings: Settings, me: Me, group_id: str, person: str, role: str
) -> list[MemberOut]:
    g, mine = await find_group(db, group_id, me)
    if require_member(mine) != "owner":
        raise AppError("GROUP_OWNER_ONLY", "Only the owner changes roles.", 403)
    target = await _member_by_person(db, settings, g.id, person)
    if target.user_id == me.user.id:
        raise AppError("MEMBER_NOT_FOUND", "That member was not found.", 404)
    if role == "owner":
        target.role = "owner"
        await db.execute(
            update(GroupMember)
            .where(GroupMember.group_id == g.id, GroupMember.user_id == me.user.id)
            .values(role="admin")
        )
    else:
        target.role = role
    await db.commit()
    return await members(db, settings, me, group_id)


async def remove_member(
    db: AsyncSession, settings: Settings, me: Me, group_id: str, person: str
) -> list[MemberOut]:
    g, mine = await find_group(db, group_id, me)
    mine = _require_staff(mine)
    target = await _member_by_person(db, settings, g.id, person)
    if target.user_id == me.user.id:
        raise AppError("MEMBER_NOT_FOUND", "That member was not found.", 404)
    if target.role == "owner" or (target.role == "admin" and mine != "owner"):
        raise AppError("GROUP_OWNER_ONLY", "Only the owner can remove admins.", 403)
    await db.delete(target)
    await db.commit()
    return await members(db, settings, me, group_id)


# ---- Posts --------------------------------------------------------------------------------


@dataclass
class _Counts:
    poll: dict[str, dict[str, int]]
    my_vote: dict[str, str]
    debate: dict[str, dict[str, int]]
    my_side: dict[str, str]
    replies: dict[str, dict[str, int]]


async def _counts(db: AsyncSession, post_ids: list[str], user_id: uuid.UUID | None) -> _Counts:
    c = _Counts({}, {}, {}, {}, {})
    if not post_ids:
        return c
    for post, option, n in await db.execute(
        select(GroupPollVote.post_id, GroupPollVote.option, func.count())
        .where(GroupPollVote.post_id.in_(post_ids))
        .group_by(GroupPollVote.post_id, GroupPollVote.option)
    ):
        c.poll.setdefault(post, {})[option] = n
    for post, side, n in await db.execute(
        select(GroupDebateVote.post_id, GroupDebateVote.side, func.count())
        .where(GroupDebateVote.post_id.in_(post_ids))
        .group_by(GroupDebateVote.post_id, GroupDebateVote.side)
    ):
        c.debate.setdefault(post, {})[side] = n
    for post, side, n in await db.execute(
        select(GroupDebateReply.post_id, GroupDebateReply.side, func.count())
        .where(GroupDebateReply.post_id.in_(post_ids), GroupDebateReply.removed_at.is_(None))
        .group_by(GroupDebateReply.post_id, GroupDebateReply.side)
    ):
        c.replies.setdefault(post, {})[side] = n
    if user_id is not None:
        for post, option in await db.execute(
            select(GroupPollVote.post_id, GroupPollVote.option).where(
                GroupPollVote.post_id.in_(post_ids), GroupPollVote.user_id == user_id
            )
        ):
            c.my_vote[post] = option
        for post, side in await db.execute(
            select(GroupDebateVote.post_id, GroupDebateVote.side).where(
                GroupDebateVote.post_id.in_(post_ids), GroupDebateVote.user_id == user_id
            )
        ):
            c.my_side[post] = side
    return c


def _post_out(
    settings: Settings,
    p: GroupPost,
    counts: _Counts,
    titles: dict[str, Any],
    viewer: uuid.UUID | None,
    folded: bool = False,
) -> PostOut | None:
    base: dict[str, Any] = {
        "id": p.id,
        "group_id": p.group_id,
        "author": PersonOut(
            id=person_id(settings, p.user_id), name=p.author_name, avatar=p.author_avatar
        ),
        "mine": viewer is not None and p.user_id == viewer,
        "created_at": p.created_at,
        "spoiler": p.spoiler,
        "kind": p.kind,
        "text": p.text,
        "folded": folded,
    }
    if p.kind == "title":
        t = titles.get(p.title_id or "")
        if t is None:
            return None
        base["title"] = PostTitle(**_card(t).model_dump(), year=t.year, runtime_min=t.runtime_min)
    elif p.kind == "poll":
        votes = counts.poll.get(p.id, {})
        base["poll"] = PollOut(
            question=p.poll_question or "",
            options=[
                PollOption(id=o["id"], label=o["label"], votes=votes.get(o["id"], 0))
                for o in p.poll_options or []
            ],
            my_vote=counts.my_vote.get(p.id),
            total=sum(votes.values()),
        )
    elif p.kind == "debate":
        sides = counts.debate.get(p.id, {})
        replies = counts.replies.get(p.id, {})
        base["debate"] = DebateOut(
            take=p.debate_take or "",
            agree=sides.get("agree", 0),
            disagree=sides.get("disagree", 0),
            my_side=counts.my_side.get(p.id),
            replies=ReplyCounts(agree=replies.get("agree", 0), disagree=replies.get("disagree", 0)),
        )
    return PostOut(**base)


async def _one_out(db: AsyncSession, settings: Settings, p: GroupPost, me: Me) -> PostOut:
    counts = await _counts(db, [p.id], me.user.id)
    titles = await _visible(db, [p.title_id] if p.title_id else [], me.scope)
    out = _post_out(settings, p, counts, titles, me.user.id)
    if out is None:
        raise AppError("POST_NOT_FOUND", "That post was not found.", 404)
    return out


async def posts(db: AsyncSession, settings: Settings, me: Me, group_id: str) -> list[PostOut]:
    g, role = await find_group(db, group_id, me)
    if role is not None:
        # Reading the group reads its "N new posts" notice (D-146).
        await notices.mark_read_by_key(db, me.user.id, f"group_posts:{g.id}")
        await db.commit()
    blocked = await _blocked(db, me.user.id)
    muted = await _muted(db, me.user.id)
    stmt = select(GroupPost).where(GroupPost.group_id == g.id, GroupPost.removed_at.is_(None))
    if blocked:
        stmt = stmt.where(GroupPost.user_id.not_in(blocked))
    latest = list(
        await db.scalars(
            stmt.order_by(GroupPost.created_at.desc(), GroupPost.id.desc()).limit(POSTS_SHOWN)
        )
    )
    latest.reverse()
    counts = await _counts(db, [p.id for p in latest], me.user.id)
    titles = await _visible(db, [p.title_id for p in latest if p.title_id], me.scope)
    out = []
    for p in latest:
        shown = _post_out(settings, p, counts, titles, me.user.id, p.user_id in muted)
        if shown is not None:
            out.append(shown)
    return out


@dataclass
class Hidden:
    """Whose live events a reader doesn't get as they are: people they blocked (dropped) and
    muted (sent as a reload, so the list folds them)."""

    blocked: set[str]
    muted: set[str]


async def hidden_people(db: AsyncSession, settings: Settings, me: Me) -> Hidden:
    return Hidden(
        blocked={person_id(settings, u) for u in await _blocked(db, me.user.id)},
        muted={person_id(settings, u) for u in await _muted(db, me.user.id)},
    )


def event_for(event: dict[str, Any], hidden: Hidden) -> dict[str, Any] | None:
    """A group event as this reader gets it. The author's id is never passed on."""
    who = event.get("user")
    shown = {k: v for k, v in event.items() if k != "user"}
    if event.get("type") == "post" and who in hidden.blocked:
        return None
    if event.get("type") == "post" and who in hidden.muted:
        return {"type": "changed", "channel": event.get("channel")}
    return shown


async def publish(redis: Redis, group_id: str, event: dict[str, Any]) -> None:
    await bus.publish(redis, channel(group_id), {**event, "channel": channel(group_id)}, BACKLOG)


def _preview(p: GroupPost) -> str:
    """What a notice may say about a post: never a spoiler's text."""
    if p.kind == "message":
        return "Spoiler hidden" if p.spoiler else (p.text or "")[:120]
    if p.kind == "title":
        return "shared a film"
    if p.kind == "poll":
        return f"Poll: {p.poll_question or ''}"[:120]
    return "started a debate"


async def notify_post(
    db: AsyncSession, settings: Settings, enqueue: Enqueue, g: CommunityGroup, p: GroupPost
) -> int:
    """Tells the group's other members (D-146), leaving out anyone who muted or blocked the
    author, and closing accounts. Grouped: one notice per person per group."""
    author = p.user_id
    quiet = select(UserMute.muter_id).where(UserMute.muted_id == author)
    blocking = select(UserBlock.blocker_id).where(UserBlock.blocked_id == author)
    recipients = list(
        await db.scalars(
            select(GroupMember.user_id)
            .join(User, User.id == GroupMember.user_id)
            .where(
                GroupMember.group_id == g.id,
                GroupMember.user_id != author,
                GroupMember.user_id.not_in(quiet),
                GroupMember.user_id.not_in(blocking),
                User.delete_after.is_(None),
            )
        )
    )
    if not recipients:
        return 0
    return await notices.group_posts(
        db,
        settings,
        enqueue,
        group_id=g.id,
        group_name=g.name,
        author_name=p.author_name,
        preview=_preview(p),
        recipients=recipients,
    )


async def create_post(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    group_id: str,
    body: PostIn,
    enqueue: Enqueue | None = None,
) -> PostOut:
    g, role = await find_group(db, group_id, me)
    require_member(role)
    await writer(db, me)
    p = GroupPost(
        id=_id("gp"),
        group_id=g.id,
        user_id=me.user.id,
        profile_id=me.profile.id,
        author_name=me.profile.name,
        author_avatar=me.profile.avatar,
        kind=body.kind,
        text=body.text,
        spoiler=body.spoiler,
        created_at=_now(),
    )
    if body.kind == "message":
        if not body.text:
            raise AppError("VALIDATION_ERROR", "Write a message.", 422)
    elif body.kind == "title":
        p.title_id = (await _visible_title(db, body.title_id, me.scope)).id
    elif body.kind == "poll":
        options = [o.strip() for o in body.options if o.strip()]
        if not body.question or not 2 <= len(options) <= 6:
            raise AppError("VALIDATION_ERROR", "A poll needs a question and 2 to 6 options.", 422)
        p.poll_question = body.question
        p.poll_options = [{"id": chr(97 + i), "label": o} for i, o in enumerate(options)]
    else:
        if len(body.take) < 5:
            raise AppError("VALIDATION_ERROR", "Write your hot take.", 422)
        p.debate_take = body.take
    await _clean(
        db,
        redis,
        settings,
        "\n".join(
            [
                body.text,
                p.poll_question or "",
                *(o["label"] for o in p.poll_options or []),
                p.debate_take or "",
            ]
        ).strip(),
    )
    await _slow(redis, me.user.id)
    await enforce(
        redis, POSTS_PER_HOUR, str(me.user.id), "You’ve posted a lot this hour. Take a break."
    )
    db.add(p)
    await db.commit()
    out = await _one_out(db, settings, p, me)
    who = person_id(settings, me.user.id)
    if p.kind == "message":
        shared = out.model_copy(update={"mine": False}).model_dump(mode="json")
        await publish(redis, g.id, {"type": "post", "post": shared, "user": who})
    else:
        # Cards, polls and debates depend on who reads them (territory, votes): readers reload.
        await publish(redis, g.id, {"type": "changed", "user": who})
    if enqueue is not None:
        await notify_post(db, settings, enqueue, g, p)
    return out


async def _post(
    db: AsyncSession, group_id: str, post_id: str, me: Me, kind: str | None = None
) -> tuple[GroupPost, str]:
    g, role = await find_group(db, group_id, me)
    role = require_member(role)
    p = await db.get(GroupPost, post_id)
    if p is None or p.group_id != g.id or p.removed_at is not None or (kind and p.kind != kind):
        raise AppError("POST_NOT_FOUND", "That post was not found.", 404)
    return p, role


async def delete_post(db: AsyncSession, redis: Redis, me: Me, group_id: str, post_id: str) -> None:
    p, role = await _post(db, group_id, post_id, me)
    if p.user_id != me.user.id and role == "member":
        raise AppError("GROUP_ADMIN_ONLY", "Only owners and admins can remove posts.", 403)
    p.removed_at = _now()
    if p.user_id != me.user.id:
        p.removed_by = me.user.id
    await db.commit()
    await publish(redis, p.group_id, {"type": "post_removed", "post_id": p.id})


async def vote(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    group_id: str,
    post_id: str,
    option: str,
) -> PostOut:
    p, _ = await _post(db, group_id, post_id, me, "poll")
    if option not in {o["id"] for o in p.poll_options or []}:
        raise AppError("VALIDATION_ERROR", "Pick one of the options.", 422)
    existing = await db.get(GroupPollVote, (p.id, me.user.id))
    if existing is None:
        db.add(GroupPollVote(post_id=p.id, user_id=me.user.id, option=option, voted_at=_now()))
    else:
        existing.option = option
        existing.voted_at = _now()
    await db.commit()
    await publish(redis, p.group_id, {"type": "changed", "user": person_id(settings, me.user.id)})
    return await _one_out(db, settings, p, me)


async def _take_side(
    db: AsyncSession, post_id: str, user_id: uuid.UUID, side: str, keep: bool
) -> None:
    existing = await db.get(GroupDebateVote, (post_id, user_id))
    if existing is None:
        db.add(GroupDebateVote(post_id=post_id, user_id=user_id, side=side, voted_at=_now()))
    elif not keep:
        existing.side = side
        existing.voted_at = _now()


async def side(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    group_id: str,
    post_id: str,
    chosen: str,
) -> PostOut:
    p, _ = await _post(db, group_id, post_id, me, "debate")
    await _take_side(db, p.id, me.user.id, chosen, keep=False)
    await db.commit()
    await publish(redis, p.group_id, {"type": "changed", "user": person_id(settings, me.user.id)})
    return await _one_out(db, settings, p, me)


def _reply_out(settings: Settings, r: GroupDebateReply) -> ReplyOut:
    return ReplyOut(
        id=r.id,
        side=r.side,
        author=PersonOut(
            id=person_id(settings, r.user_id), name=r.author_name, avatar=r.author_avatar
        ),
        text=r.text,
        created_at=r.created_at,
    )


async def replies(
    db: AsyncSession, settings: Settings, me: Me, group_id: str, post_id: str
) -> list[ReplyOut]:
    p, _ = await _post(db, group_id, post_id, me, "debate")
    blocked = await _blocked(db, me.user.id)
    stmt = select(GroupDebateReply).where(
        GroupDebateReply.post_id == p.id, GroupDebateReply.removed_at.is_(None)
    )
    if blocked:
        stmt = stmt.where(GroupDebateReply.user_id.not_in(blocked))
    rows = await db.scalars(
        stmt.order_by(GroupDebateReply.created_at, GroupDebateReply.id).limit(REPLIES_SHOWN)
    )
    return [_reply_out(settings, r) for r in rows]


async def reply(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    group_id: str,
    post_id: str,
    body: ReplyIn,
) -> ReplyOut:
    p, _ = await _post(db, group_id, post_id, me, "debate")
    await writer(db, me)
    await _clean(db, redis, settings, body.text)
    await _slow(redis, me.user.id)
    await enforce(
        redis, POSTS_PER_HOUR, str(me.user.id), "You’ve posted a lot this hour. Take a break."
    )
    r = GroupDebateReply(
        id=_id("dr"),
        post_id=p.id,
        user_id=me.user.id,
        profile_id=me.profile.id,
        author_name=me.profile.name,
        author_avatar=me.profile.avatar,
        side=body.side,
        text=body.text,
        created_at=_now(),
    )
    db.add(r)
    # Replying on a side counts as taking it, unless they already took one.
    await _take_side(db, p.id, me.user.id, body.side, keep=True)
    await db.commit()
    await publish(redis, p.group_id, {"type": "changed", "user": person_id(settings, me.user.id)})
    return _reply_out(settings, r)


# ---- Shared watchlist ---------------------------------------------------------------------


async def watchlist(db: AsyncSession, me: Me, group_id: str) -> list[WatchItemOut]:
    g, _ = await find_group(db, group_id, me)
    rows = list(
        await db.scalars(
            select(GroupWatchItem)
            .where(GroupWatchItem.group_id == g.id)
            .order_by(GroupWatchItem.added_at.desc())
        )
    )
    titles = await _visible(db, [w.title_id for w in rows], me.scope)
    return [
        WatchItemOut(title=_card(titles[w.title_id]), added_by=w.added_by_name, added_at=w.added_at)
        for w in rows
        if w.title_id in titles
    ]


async def set_watchlist(
    db: AsyncSession, me: Me, group_id: str, key: str, on: bool
) -> list[WatchItemOut]:
    g, role = await find_group(db, group_id, me)
    require_member(role)
    title = await _visible_title(db, key, me.scope)
    await db.execute(
        delete(GroupWatchItem).where(
            GroupWatchItem.group_id == g.id, GroupWatchItem.title_id == title.id
        )
    )
    if on:
        db.add(
            GroupWatchItem(
                group_id=g.id,
                title_id=title.id,
                user_id=me.user.id,
                added_by_name=me.profile.name,
                added_at=_now(),
            )
        )
    await db.commit()
    return await watchlist(db, me, group_id)


# ---- People: follows, blocks, mutes -------------------------------------------------------


@dataclass
class Known:
    user_id: uuid.UUID
    name: str
    avatar: str


async def known(db: AsyncSession, settings: Settings, me: Me) -> dict[str, Known]:
    """The people this account can name: people they follow, have been in a party with, share
    a group with, or blocked or muted. Keyed by person id. Accounts that blocked them, and
    closing accounts, are left out (blocked and muted ones stay, so they can be undone)."""
    found: dict[uuid.UUID, Known] = {}

    def add(user_id: uuid.UUID, name: str, avatar: str) -> None:
        if user_id != me.user.id and user_id not in found:
            found[user_id] = Known(user_id, name, avatar)

    for f in await db.scalars(select(Follow).where(Follow.follower_id == me.user.id)):
        add(f.followed_id, f.label, f.avatar)
    for b in await db.scalars(select(UserBlock).where(UserBlock.blocker_id == me.user.id)):
        add(b.blocked_id, b.label, "ember")
    for mute in await db.scalars(select(UserMute).where(UserMute.muter_id == me.user.id)):
        add(mute.muted_id, mute.label, mute.avatar)
    pmine = parties.Me(user=me.user, profile=me.profile, scope=me.scope)
    for _cid, user, name, avatar in await parties.contacts(db, settings, pmine):
        add(user.id, name, avatar)
    mine = select(GroupMember.group_id).where(GroupMember.user_id == me.user.id)
    for m in await db.scalars(
        select(GroupMember)
        .where(GroupMember.group_id.in_(mine), GroupMember.user_id != me.user.id)
        .order_by(GroupMember.joined_at.desc())
        .limit(PEOPLE_SHOWN * 2)
    ):
        add(m.user_id, m.name, m.avatar)
    blockers = set(
        await db.scalars(select(UserBlock.blocker_id).where(UserBlock.blocked_id == me.user.id))
    )
    closing = (
        set(
            await db.scalars(
                select(User.id).where(User.id.in_(list(found)), User.delete_after.is_not(None))
            )
        )
        if found
        else set()
    )
    return {
        person_id(settings, k.user_id): k
        for k in found.values()
        if k.user_id not in blockers and k.user_id not in closing
    }


async def _person(db: AsyncSession, settings: Settings, me: Me, person: str) -> Known:
    people = await known(db, settings, me)
    for pid, k in people.items():
        if hmac.compare_digest(pid, person):
            return k
    raise AppError("PERSON_NOT_FOUND", "That person was not found.", 404)


async def people(db: AsyncSession, settings: Settings, me: Me) -> list[FollowedPerson]:
    following = set(
        await db.scalars(select(Follow.followed_id).where(Follow.follower_id == me.user.id))
    )
    listed = list((await known(db, settings, me)).items())[:PEOPLE_SHOWN]
    return [
        FollowedPerson(id=pid, name=k.name, avatar=k.avatar, following=k.user_id in following)
        for pid, k in listed
    ]


async def follow(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, person: str, on: bool
) -> FollowedPerson:
    k = await _person(db, settings, me, person)
    pid = person_id(settings, k.user_id)
    if on:
        if k.user_id in await _blocked(db, me.user.id):
            raise AppError("PERSON_BLOCKED", "Unblock them first.", 409)
        await enforce(redis, FOLLOWS_PER_HOUR, str(me.user.id))
        if await db.get(Follow, (me.user.id, k.user_id)) is None:
            db.add(
                Follow(
                    follower_id=me.user.id,
                    followed_id=k.user_id,
                    label=k.name,
                    avatar=k.avatar,
                    created_at=_now(),
                )
            )
    else:
        await db.execute(
            delete(Follow).where(Follow.follower_id == me.user.id, Follow.followed_id == k.user_id)
        )
    await db.commit()
    return FollowedPerson(id=pid, name=k.name, avatar=k.avatar, following=on)


async def safety(db: AsyncSession, settings: Settings, me: Me) -> Safety:
    blocks = await db.scalars(
        select(UserBlock)
        .where(UserBlock.blocker_id == me.user.id)
        .order_by(UserBlock.created_at.desc())
    )
    mutes = await db.scalars(
        select(UserMute).where(UserMute.muter_id == me.user.id).order_by(UserMute.created_at.desc())
    )
    return Safety(
        blocked=[
            PersonOut(id=person_id(settings, b.blocked_id), name=b.label, avatar="ember")
            for b in blocks
        ],
        muted=[
            PersonOut(id=person_id(settings, m.muted_id), name=m.label, avatar=m.avatar)
            for m in mutes
        ],
    )


async def set_safety(
    db: AsyncSession, settings: Settings, me: Me, person: str, kind: str, on: bool
) -> Safety:
    k = await _person(db, settings, me, person)
    if kind == "block":
        await db.execute(
            delete(UserBlock).where(
                UserBlock.blocker_id == me.user.id, UserBlock.blocked_id == k.user_id
            )
        )
        if on:
            db.add(
                UserBlock(
                    blocker_id=me.user.id, blocked_id=k.user_id, label=k.name, created_at=_now()
                )
            )
            # A block ends following both ways: neither invites reach the other straight away.
            await db.execute(
                delete(Follow).where(
                    or_(
                        (Follow.follower_id == me.user.id) & (Follow.followed_id == k.user_id),
                        (Follow.follower_id == k.user_id) & (Follow.followed_id == me.user.id),
                    )
                )
            )
    else:
        await db.execute(
            delete(UserMute).where(UserMute.muter_id == me.user.id, UserMute.muted_id == k.user_id)
        )
        if on:
            db.add(
                UserMute(
                    muter_id=me.user.id,
                    muted_id=k.user_id,
                    label=k.name,
                    avatar=k.avatar,
                    created_at=_now(),
                )
            )
    await db.commit()
    return await safety(db, settings, me)


# ---- Ratings and reviews ------------------------------------------------------------------


def _review_out(r: TitleReview) -> ReviewOut:
    return ReviewOut(
        id=r.id,
        author=r.author_name,
        rating=r.rating,
        body=r.body,
        spoiler=r.spoiler,
        created_at=r.created_at,
    )


async def reviews(
    db: AsyncSession, key: str, scope: Scope, viewer: uuid.UUID | None, cursor: str | None
) -> Reviews:
    title = await catalogue.require_available(db, key, scope)
    stmt = select(TitleReview).where(
        TitleReview.title_id == title.id, TitleReview.removed_at.is_(None)
    )
    blocked = await _blocked(db, viewer) if viewer else set()
    if blocked:
        stmt = stmt.where(TitleReview.user_id.not_in(blocked))
    if cursor:
        at, rid = catalogue.decode_cursor(cursor, 2)
        stmt = stmt.where(
            tuple_(TitleReview.created_at, TitleReview.id) < (datetime.fromisoformat(at), rid)
        )
    rows = list(
        await db.scalars(
            stmt.order_by(TitleReview.created_at.desc(), TitleReview.id.desc()).limit(
                REVIEWS_PAGE + 1
            )
        )
    )
    more = len(rows) > REVIEWS_PAGE
    rows = rows[:REVIEWS_PAGE]
    return Reviews(
        items=[_review_out(r) for r in rows],
        next_cursor=catalogue.encode_cursor([rows[-1].created_at.isoformat(), rows[-1].id])
        if more
        else None,
    )


async def my_review(db: AsyncSession, profile: Profile, key: str, scope: Scope) -> MyReview:
    title = await catalogue.require_available(db, key, scope)
    rating = await db.get(TitleRating, (profile.id, title.id))
    review = await db.scalar(
        select(TitleReview).where(
            TitleReview.profile_id == profile.id,
            TitleReview.title_id == title.id,
            TitleReview.removed_at.is_(None),
        )
    )
    return MyReview(
        rating=rating.rating if rating else None, review=_review_out(review) if review else None
    )


async def rate(
    db: AsyncSession, user: User, profile: Profile, key: str, scope: Scope, value: int
) -> MyReview:
    title = await catalogue.require_available(db, key, scope)
    found = await db.get(TitleRating, (profile.id, title.id))
    # The title's average and count move with each rating, in one statement so concurrent
    # ratings cannot overwrite each other. Cached catalogue answers catch up within their TTL
    # (D-140): a rating is not worth making every cached page stale at once.
    if found is None:
        db.add(
            TitleRating(
                profile_id=profile.id,
                title_id=title.id,
                user_id=user.id,
                rating=value,
                updated_at=_now(),
            )
        )
        await db.execute(
            update(Title)
            .where(Title.id == title.id)
            .values(
                rating_avg=(Title.rating_avg * Title.rating_count + value)
                / (Title.rating_count + 1),
                rating_count=Title.rating_count + 1,
            )
        )
    elif found.rating != value:
        await db.execute(
            update(Title)
            .where(Title.id == title.id, Title.rating_count > 0)
            .values(rating_avg=Title.rating_avg + (value - found.rating) / Title.rating_count)
        )
        found.rating = value
        found.updated_at = _now()
    await db.commit()
    return await my_review(db, profile, key, scope)


async def save_review(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, key: str, body: ReviewIn
) -> MyReview:
    title = await catalogue.require_available(db, key, me.scope)
    await writer(db, me)
    rating = await db.get(TitleRating, (me.profile.id, title.id))
    if rating is None:
        raise AppError("RATING_REQUIRED", "Rate the title first.", 422)
    await _clean(db, redis, settings, body.body)
    await enforce(
        redis, REVIEWS_PER_HOUR, str(me.user.id), "You’ve written a lot of reviews this hour."
    )
    existing = await db.scalar(
        select(TitleReview).where(
            TitleReview.profile_id == me.profile.id, TitleReview.title_id == title.id
        )
    )
    now = _now()
    if existing is None:
        db.add(
            TitleReview(
                id=_id("rev"),
                title_id=title.id,
                user_id=me.user.id,
                profile_id=me.profile.id,
                author_name=me.profile.name,
                rating=rating.rating,
                body=body.body,
                spoiler=body.spoiler,
                created_at=now,
                updated_at=now,
            )
        )
    else:
        # Rewriting a review a moderator removed brings it back for another look only if it is
        # reported again; it is shown like any other.
        existing.rating = rating.rating
        existing.body = body.body
        existing.spoiler = body.spoiler
        existing.author_name = me.profile.name
        existing.removed_at = None
        existing.removed_by = None
        existing.updated_at = now
    await db.commit()
    return await my_review(db, me.profile, key, me.scope)


async def delete_review(db: AsyncSession, me: Me, key: str) -> MyReview:
    title = await catalogue.require_available(db, key, me.scope)
    await db.execute(
        delete(TitleReview).where(
            TitleReview.profile_id == me.profile.id, TitleReview.title_id == title.id
        )
    )
    await db.commit()
    return await my_review(db, me.profile, key, me.scope)


# ---- Reports and the Studio queue ---------------------------------------------------------


async def _report_target(
    db: AsyncSession, settings: Settings, me: Me, target: ReportTarget
) -> tuple[uuid.UUID | None, str]:
    """The reported account and an excerpt, once the reporter is shown to be able to see it."""
    if target.kind == "post":
        p = await db.get(GroupPost, target.id)
        if p is not None and p.removed_at is None:
            try:
                await find_group(db, p.group_id, me)
            except AppError:
                p = None
        if p is None or p.removed_at is not None:
            raise AppError("REPORT_TARGET_NOT_FOUND", "That post was not found.", 404)
        return p.user_id, (p.text or p.debate_take or p.poll_question or "")[:200]
    if target.kind == "reply":
        r = await db.get(GroupDebateReply, target.id)
        parent = await db.get(GroupPost, r.post_id) if r else None
        try:
            if parent is not None:
                await find_group(db, parent.group_id, me)
        except AppError:
            parent = None
        if r is None or r.removed_at is not None or parent is None:
            raise AppError("REPORT_TARGET_NOT_FOUND", "That reply was not found.", 404)
        return r.user_id, r.text[:200]
    if target.kind == "review":
        rv = await db.get(TitleReview, target.id)
        if rv is None or rv.removed_at is not None:
            raise AppError("REPORT_TARGET_NOT_FOUND", "That review was not found.", 404)
        await catalogue.require_available(db, rv.title_id, me.scope)
        return rv.user_id, rv.body[:200]
    k = await _person(db, settings, me, target.id)
    return k.user_id, ""


async def report(db: AsyncSession, redis: Redis, settings: Settings, me: Me, body: ReportIn) -> str:
    target_user, excerpt = await _report_target(db, settings, me, body.target)
    if target_user == me.user.id:
        raise AppError("VALIDATION_ERROR", "You can’t report yourself.", 422)
    existing = await db.scalar(
        select(CommunityReport.id).where(
            CommunityReport.user_id == me.user.id,
            CommunityReport.target_kind == body.target.kind,
            CommunityReport.target_id == body.target.id,
        )
    )
    if existing is not None:
        return existing
    await enforce(
        redis, REPORTS_PER_HOUR, str(me.user.id), "You’ve sent a lot of reports this hour."
    )
    r = CommunityReport(
        id=_id("rep"),
        user_id=me.user.id,
        target_kind=body.target.kind,
        target_id=body.target.id,
        target_user_id=target_user,
        reason=body.reason,
        note=body.note,
        excerpt=excerpt,
        status="open",
        created_at=_now(),
    )
    db.add(r)
    await db.commit()
    return r.id


def _queue_item(r: CommunityReport) -> ModerationReport:
    return ModerationReport(
        id=r.id,
        target=ReportTarget(kind=r.target_kind, id=r.target_id),
        reason=r.reason,
        note=r.note,
        excerpt=r.excerpt,
        status=r.status,
        created_at=r.created_at,
    )


async def queue(db: AsyncSession) -> list[ModerationReport]:
    rows = await db.scalars(
        select(CommunityReport)
        .order_by((CommunityReport.status == "open").desc(), CommunityReport.created_at.desc())
        .limit(200)
    )
    return [_queue_item(r) for r in rows]


async def moderate(
    db: AsyncSession, redis: Redis, moderator: uuid.UUID, report_id: str, action: str
) -> ModerationReport:
    r = await db.get(CommunityReport, report_id)
    if r is None:
        raise AppError("REPORT_NOT_FOUND", "That report was not found.", 404)
    if action == "remove" and r.target_kind == "person":
        raise AppError(
            "REPORT_ACTION_INVALID",
            "A person can’t be removed. Pause their posting from Bans, or dismiss the report.",
            422,
        )
    now = _now()
    removed_group: str | None = None
    if action == "remove":
        if r.target_kind == "post":
            p = await db.get(GroupPost, r.target_id)
            if p is not None and p.removed_at is None:
                p.removed_at, p.removed_by, removed_group = now, moderator, p.group_id
        elif r.target_kind == "reply":
            rp = await db.get(GroupDebateReply, r.target_id)
            if rp is not None and rp.removed_at is None:
                rp.removed_at, rp.removed_by = now, moderator
        else:
            rv = await db.get(TitleReview, r.target_id)
            if rv is not None and rv.removed_at is None:
                rv.removed_at, rv.removed_by = now, moderator
    status = "removed" if action == "remove" else "dismissed"
    # Every open report of the same thing is settled with it.
    await db.execute(
        update(CommunityReport)
        .where(
            CommunityReport.target_kind == r.target_kind,
            CommunityReport.target_id == r.target_id,
            CommunityReport.status == "open",
        )
        .values(status=status, decided_by=moderator, decided_at=now)
    )
    await audit.record(
        db,
        actor=moderator,
        action=f"community.report.{action}",
        target_type=f"community_{r.target_kind}",
        target_id=r.target_id,
        details={"report": r.id, "reason": r.reason},
    )
    await db.commit()
    await db.refresh(r)
    if removed_group:
        await publish(redis, removed_group, {"type": "post_removed", "post_id": r.target_id})
    return _queue_item(r)

"""Movie Circles (spec 8.8, D-077). Every rule is kept here, on the server:

- A circle is readable by anyone who may see the title (territory, age ceiling), guests too,
  unless the profile has circles off (kids profiles, by default).
- The window holds comments up to the viewer's position only (spoiler-safe), with a count of
  what stays hidden. "After the credits" and "Show all" open once the viewer has finished,
  as recorded in their watch progress.
- Writing needs a verified account, a profile with circles on and no circle ban; comments go
  through the filters, slow mode and an hourly limit. Private comments are notes only their
  author gets; anonymous ones carry no name.
- A viewer never sees comments by someone they blocked. A comment reported by enough people
  waits for a moderator; a moderator's hide takes it from every circle at once.
"""

import hashlib
import hmac
import secrets
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from redis.asyncio import Redis
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import Viewer
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.availability import episode_out
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Episode, Season, Title
from app.modules.circles import filters, live, words
from app.modules.circles.models import (
    CircleBan,
    CircleComment,
    CircleLike,
    CircleReport,
    ReactionBin,
    ReactionHour,
    UserBlock,
)
from app.modules.circles.schemas import (
    REACTIONS,
    AuthorOut,
    BlockList,
    BlockOut,
    CircleCommentOut,
    CircleExport,
    CircleWindowOut,
    CommentIn,
    ExportedComment,
    LikeOut,
    ReactionCount,
    ReactionsIn,
    ReportIn,
)
from app.modules.library.models import WatchProgress
from app.modules.profiles.models import Profile
from app.modules.users.models import User, UserSettings
from app.realtime import bus

WINDOW_SEC = 300
MAX_ITEMS = 200
FINISHED_SHARE = 0.9
DUPLICATE_MINUTES = 10
HOURLY = "circle_comments_hour"
REACT_LIMIT = Limit("circle_reactions", 40, 60)
REPORT_LIMIT = Limit("circle_reports", 20, 3600)
BLOCK_LIMIT = Limit("user_blocks", 30, 3600)


def _now() -> datetime:
    return datetime.now(UTC)


def channel(title_id: str) -> str:
    return f"circle:{title_id}"


def block_id(settings: Settings, blocker: uuid.UUID, blocked: uuid.UUID) -> str:
    """Names one block in the blocker's list; unlike author ids it cannot be matched with
    anyone's comments."""
    mac = hmac.new(
        settings.secret_key.encode(), f"block:{blocker}:{blocked}".encode(), hashlib.sha256
    )
    return "b_" + mac.hexdigest()[:16]


def author_id(settings: Settings, user_id: uuid.UUID) -> str:
    mac = hmac.new(settings.secret_key.encode(), f"author:{user_id}".encode(), hashlib.sha256)
    return "a_" + mac.hexdigest()[:16]


class Reader:
    """Who reads a circle: the account and profile, when signed in with one."""

    def __init__(self, viewer: Viewer, profile: Profile | None) -> None:
        self.user: User | None = viewer.user
        self.profile = profile

    @property
    def user_id(self) -> uuid.UUID | None:
        return self.user.id if self.user else None


async def reader_of(db: AsyncSession, viewer: Viewer) -> Reader:
    profile = None
    if viewer.session is not None and viewer.user is not None and viewer.session.profile_id:
        found = await db.get(Profile, viewer.session.profile_id)
        if found is not None and found.user_id == viewer.user.id:
            profile = found
    return Reader(viewer, profile)


def _circles_on(reader: Reader) -> None:
    if reader.profile is not None and not reader.profile.circles:
        raise AppError(
            "CIRCLES_OFF",
            "Movie Circles are off for this profile. The account owner can turn them on in "
            "Profiles.",
            403,
        )


async def open_title(db: AsyncSession, reader: Reader, scope: Scope, key: str) -> Title:
    title = await catalogue.require_available(db, key, scope)
    _circles_on(reader)
    return title


async def _episode(db: AsyncSession, title: Title, episode_id: str | None) -> str:
    """An episode's circle opens with the episode (D-079): drafts and episodes not yet out
    have none, so nothing is posted ahead of a release."""
    if episode_id is None:
        return ""
    found = await db.scalar(
        select(Episode.id)
        .join(Season, Season.id == Episode.season_id)
        .where(
            Episode.id == episode_id,
            Season.title_id == title.id,
            episode_out(datetime.now(UTC)),
        )
    )
    if found is None:
        raise AppError("EPISODE_NOT_FOUND", "That episode is not part of this title.", 404)
    return found


async def finished(db: AsyncSession, reader: Reader, title: Title) -> bool:
    if reader.profile is None:
        return False
    row = await db.get(WatchProgress, (reader.profile.id, title.id))
    if row is None:
        return False
    return row.finished or (
        row.duration_sec > 0 and row.position_sec >= FINISHED_SHARE * row.duration_sec
    )


async def blocked_by(db: AsyncSession, user_id: uuid.UUID | None) -> set[uuid.UUID]:
    if user_id is None:
        return set()
    rows = await db.scalars(select(UserBlock.blocked_id).where(UserBlock.blocker_id == user_id))
    return set(rows)


def _visible_to(reader: Reader, blocked: set[uuid.UUID]) -> list[ColumnElement[bool]]:
    me = reader.user_id
    seen_by_others = and_(CircleComment.status == "visible", CircleComment.visibility != "private")
    rules: list[ColumnElement[bool]] = []
    if me is None:
        rules.append(seen_by_others)
    else:
        # Their own comments stay with their author while held for review.
        rules.append(
            or_(
                seen_by_others,
                and_(CircleComment.user_id == me, CircleComment.status != "hidden"),
            )
        )
    if blocked:
        rules.append(CircleComment.user_id.not_in(blocked))
    return rules


def to_out(
    settings: Settings, c: CircleComment, me: uuid.UUID | None, liked: bool, top: bool
) -> CircleCommentOut:
    anonymous = c.visibility == "anonymous"
    return CircleCommentOut(
        id=c.id,
        title_id=c.title_id,
        episode_id=c.episode_id,
        thread=c.thread,
        movie_time_sec=c.movie_time_sec,
        author=None
        if anonymous
        else AuthorOut(
            id=author_id(settings, c.user_id), name=c.author_name, avatar=c.author_avatar
        ),
        visibility=c.visibility,
        mine=me is not None and c.user_id == me,
        text=c.body,
        spoiler=c.spoiler,
        likes=c.likes,
        liked=liked,
        top=top,
        created_at=c.created_at.isoformat().replace("+00:00", "Z"),
    )


def _tops(items: list[CircleComment]) -> set[str]:
    """The most-liked comment of each busy 10-second scene (three comments or more)."""
    scenes: dict[int, list[CircleComment]] = defaultdict(list)
    for c in items:
        scenes[int(c.movie_time_sec // 10)].append(c)
    out = set()
    for group in scenes.values():
        if len(group) >= 3:
            best = max(group, key=lambda c: (c.likes, c.created_at))
            if best.likes > 0:
                out.add(best.id)
    return out


async def reaction_totals(db: AsyncSession, title_id: str, episode_key: str) -> list[ReactionCount]:
    rows = dict(
        (
            await db.execute(
                select(ReactionBin.emoji, func.sum(ReactionBin.count))
                .where(ReactionBin.title_id == title_id, ReactionBin.episode_key == episode_key)
                .group_by(ReactionBin.emoji)
            )
        ).all()
    )
    return [ReactionCount(emoji=e, count=int(rows.get(e, 0))) for e in REACTIONS]


async def window(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    reader: Reader,
    scope: Scope,
    key: str,
    *,
    to: float,
    start: float | None,
    thread: str,
    episode_id: str | None,
    show_all: bool,
    said_finished: bool = False,
) -> CircleWindowOut:
    title = await open_title(db, reader, scope, key)
    episode_key = await _episode(db, title, episode_id)
    done = said_finished or await finished(db, reader, title)
    if (thread == "after_credits" or show_all) and not done:
        raise AppError(
            "CIRCLE_LOCKED",
            "This opens once you have finished the film."
            if show_all
            else "After the credits opens when you finish the film.",
            403,
        )
    me = reader.user_id
    blocked = await blocked_by(db, me)
    base: list[ColumnElement[bool]] = [
        CircleComment.title_id == title.id,
        CircleComment.episode_key == episode_key,
        CircleComment.thread == thread,
        *_visible_to(reader, blocked),
    ]
    lower = 0.0 if show_all else max(0.0, start if start is not None else to - WINDOW_SEC)
    upper = None if (show_all or thread == "after_credits") else to
    span = [CircleComment.movie_time_sec >= lower] if thread == "scene" else []
    if upper is not None:
        span.append(CircleComment.movie_time_sec <= upper)
    rows = list(
        (
            await db.scalars(
                select(CircleComment)
                .where(*base, *span)
                .order_by(CircleComment.movie_time_sec.desc(), CircleComment.created_at.desc())
                .limit(MAX_ITEMS)
            )
        ).all()
    )
    rows.reverse()
    hidden = 0
    if upper is not None:
        hidden = int(
            await db.scalar(select(func.count()).where(*base, CircleComment.movie_time_sec > upper))
            or 0
        )
    liked: set[str] = set()
    if me is not None and rows:
        liked = set(
            await db.scalars(
                select(CircleLike.comment_id).where(
                    CircleLike.user_id == me, CircleLike.comment_id.in_([c.id for c in rows])
                )
            )
        )
    tops = _tops(rows)
    return CircleWindowOut(
        items=[to_out(settings, c, me, c.id in liked, c.id in tops) for c in rows],
        hidden_after=hidden,
        viewers=await live.watching(redis, title.id, settings.playback_stale_seconds),
        reactions=await reaction_totals(db, title.id, episode_key),
        finished=done,
        last_event_id=await bus.latest_id(redis, channel(title.id)),
    )


def writer(reader: Reader) -> tuple[User, Profile]:
    user, profile = reader.user, reader.profile
    if user is None:
        raise AppError("UNAUTHENTICATED", "Sign in to join the conversation.", 401)
    if profile is None:
        raise AppError("PROFILE_REQUIRED", "Choose who is watching first.", 409)
    if user.email_verified_at is None:
        raise AppError(
            "EMAIL_NOT_VERIFIED", "Confirm your email address to join the conversation.", 403
        )
    if user.delete_after is not None:
        raise AppError(
            "ACCOUNT_CLOSING", "Your account is set to be deleted, so you can’t post.", 403
        )
    return user, profile


async def paused_until(db: AsyncSession, user_id: uuid.UUID) -> datetime | None:
    """When a moderator's posting pause ends, if one is running. One pause covers Movie Circles
    and party chat (D-084)."""
    ban = await db.get(CircleBan, user_id)
    return ban.until if ban is not None and ban.until > _now() else None


async def _not_banned(db: AsyncSession, user_id: uuid.UUID) -> None:
    ban = await db.get(CircleBan, user_id)
    if ban is not None and ban.until > _now():
        raise AppError(
            "CIRCLE_BANNED",
            "A moderator has paused your posting in Movie Circles.",
            403,
            details={"until": ban.until.isoformat().replace("+00:00", "Z")},
        )


async def _slow_mode(redis: Redis, settings: Settings, user_id: uuid.UUID) -> None:
    key = f"circle:slow:{user_id}"
    if not await redis.set(key, "1", nx=True, ex=settings.circle_slow_mode_seconds):
        ttl = max(int(await redis.ttl(key)), 1)
        raise AppError(
            "SLOW_MODE",
            "Slow mode is on: one comment every few seconds.",
            429,
            details={"retry_after_sec": ttl},
        )


async def post(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    reader: Reader,
    scope: Scope,
    key: str,
    body: CommentIn,
) -> CircleCommentOut:
    user, profile = writer(reader)
    title = await open_title(db, reader, scope, key)
    episode_key = await _episode(db, title, body.episode_id)
    await _not_banned(db, user.id)
    end = title.runtime_min * 60 + 60
    if body.thread == "scene" and body.movie_time_sec > end:
        raise AppError("VALIDATION_ERROR", "The comment needs a moment in the film.", 422)
    managed = await words.current(db, redis, settings)
    refusal = filters.check(body.text, managed.words, managed.phrases)
    if refusal is not None:
        raise AppError(refusal.code, refusal.message, 422)
    print_ = filters.fingerprint(body.text)
    repeat = await db.scalar(
        select(CircleComment.id).where(
            CircleComment.user_id == user.id,
            CircleComment.fingerprint == print_,
            CircleComment.created_at > _now() - timedelta(minutes=DUPLICATE_MINUTES),
        )
    )
    if repeat is not None:
        raise AppError("COMMENT_DUPLICATE", "You just posted that. Write something new.", 422)
    await _slow_mode(redis, settings, user.id)
    await enforce(
        redis,
        Limit(HOURLY, settings.circle_comments_per_hour, 3600),
        str(user.id),
        "You’ve posted a lot this hour. Take a break and come back soon.",
    )
    prefs = await db.get(UserSettings, user.id)
    mode = prefs.circle_mode if prefs else "private"
    comment = CircleComment(
        id="cc_" + secrets.token_urlsafe(12),
        title_id=title.id,
        episode_id=episode_key or None,
        episode_key=episode_key,
        thread=body.thread,
        movie_time_sec=round(end if body.thread == "after_credits" else body.movie_time_sec, 1),
        user_id=user.id,
        profile_id=profile.id,
        author_name=profile.name,
        author_avatar=profile.avatar,
        visibility=mode,
        body=body.text,
        fingerprint=print_,
        spoiler=body.spoiler,
        likes=0,
        status="visible",
        reports=0,
        created_at=_now(),
    )
    db.add(comment)
    await db.commit()
    out = to_out(settings, comment, user.id, False, False)
    if mode != "private":
        shared = out.model_copy(update={"mine": False})
        await bus.publish(
            redis,
            channel(title.id),
            {
                "type": "comment",
                "channel": channel(title.id),
                "comment": shared.model_dump(),
                "user": author_id(settings, user.id),
            },
            settings.realtime_backlog,
        )
    return out


async def _comment(db: AsyncSession, comment_id: str, reader: Reader) -> CircleComment:
    found = await db.get(CircleComment, comment_id)
    me = reader.user_id
    if (
        found is None
        or found.status == "hidden"
        or (found.visibility == "private" and found.user_id != me)
    ):
        raise AppError("COMMENT_NOT_FOUND", "That comment was not found.", 404)
    return found


async def like(
    db: AsyncSession, settings: Settings, reader: Reader, scope: Scope, comment_id: str, on: bool
) -> LikeOut:
    user, _profile = writer(reader)
    comment = await _comment(db, comment_id, reader)
    await open_title(db, reader, scope, comment.title_id)
    if on:
        added = await db.execute(
            insert(CircleLike)
            .values(comment_id=comment.id, user_id=user.id)
            .on_conflict_do_nothing()
        )
        changed = added.rowcount or 0  # type: ignore[attr-defined]
    else:
        removed = await db.execute(
            delete(CircleLike).where(
                CircleLike.comment_id == comment.id, CircleLike.user_id == user.id
            )
        )
        changed = -(removed.rowcount or 0)  # type: ignore[attr-defined]
    if changed:
        await db.execute(
            update(CircleComment)
            .where(CircleComment.id == comment.id)
            .values(likes=func.greatest(CircleComment.likes + changed, 0))
        )
    await db.commit()
    await db.refresh(comment)
    return LikeOut(likes=comment.likes, liked=on)


async def remove_own(
    db: AsyncSession, redis: Redis, settings: Settings, reader: Reader, comment_id: str
) -> None:
    user, _profile = writer(reader)
    comment = await db.get(CircleComment, comment_id)
    if comment is None or comment.user_id != user.id:
        raise AppError("COMMENT_NOT_FOUND", "That comment was not found.", 404)
    title_id = comment.title_id
    await db.delete(comment)
    await db.commit()
    await removed(redis, settings, title_id, comment_id)


async def removed(redis: Redis, settings: Settings, title_id: str, comment_id: str) -> None:
    """Tells every open circle to drop a comment (deleted by its author, hidden by staff)."""
    await bus.publish(
        redis,
        channel(title_id),
        {"type": "removed", "channel": channel(title_id), "comment_id": comment_id},
        settings.realtime_backlog,
    )


async def report(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    reader: Reader,
    comment_id: str,
    body: ReportIn,
) -> None:
    user, _profile = writer(reader)
    comment = await _comment(db, comment_id, reader)
    if comment.user_id == user.id:
        raise AppError("VALIDATION_ERROR", "You can delete your own comment instead.", 422)
    await enforce(redis, REPORT_LIMIT, str(user.id))
    db.add(
        CircleReport(comment_id=comment.id, reporter_id=user.id, reason=body.reason, note=body.note)
    )
    try:
        await db.flush()
    except IntegrityError:
        # Reported by this person already: one report each.
        await db.rollback()
        return
    comment.reports += 1
    held = comment.status == "visible" and comment.reports >= settings.circle_report_hold
    if held:
        comment.status = "held"
    await db.commit()
    if held:
        await removed(redis, settings, comment.title_id, comment.id)


async def block_author(
    db: AsyncSession, redis: Redis, settings: Settings, reader: Reader, comment_id: str
) -> BlockOut:
    """Blocks whoever wrote a comment, anonymous ones too, without saying who they are."""
    user, _profile = writer(reader)
    comment = await _comment(db, comment_id, reader)
    if comment.user_id == user.id:
        raise AppError("VALIDATION_ERROR", "You can’t block yourself.", 422)
    await enforce(redis, BLOCK_LIMIT, str(user.id))
    label = "Anonymous viewer" if comment.visibility == "anonymous" else comment.author_name
    await db.execute(
        insert(UserBlock)
        .values(blocker_id=user.id, blocked_id=comment.user_id, label=label)
        .on_conflict_do_nothing()
    )
    await db.commit()
    row = await db.get(UserBlock, (user.id, comment.user_id))
    assert row is not None
    return BlockOut(
        id=block_id(settings, user.id, comment.user_id),
        name=row.label,
        blocked_at=row.created_at.isoformat().replace("+00:00", "Z"),
    )


async def blocks(db: AsyncSession, settings: Settings, reader: Reader) -> BlockList:
    user, _profile = writer(reader)
    rows = await db.scalars(
        select(UserBlock)
        .where(UserBlock.blocker_id == user.id)
        .order_by(UserBlock.created_at.desc())
    )
    return BlockList(
        items=[
            BlockOut(
                id=block_id(settings, user.id, b.blocked_id),
                name=b.label,
                blocked_at=b.created_at.isoformat().replace("+00:00", "Z"),
            )
            for b in rows
        ]
    )


async def unblock(db: AsyncSession, settings: Settings, reader: Reader, target: str) -> None:
    user, _profile = writer(reader)
    blocked_ids = await db.scalars(
        select(UserBlock.blocked_id).where(UserBlock.blocker_id == user.id)
    )
    for blocked in blocked_ids:
        if hmac.compare_digest(block_id(settings, user.id, blocked), target):
            await db.execute(
                delete(UserBlock).where(
                    UserBlock.blocker_id == user.id, UserBlock.blocked_id == blocked
                )
            )
            await db.commit()
            return
    raise AppError("BLOCK_NOT_FOUND", "That person is not blocked.", 404)


async def react(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    reader: Reader,
    scope: Scope,
    key: str,
    body: ReactionsIn,
) -> None:
    user, _profile = writer(reader)
    title = await open_title(db, reader, scope, key)
    episode_key = await _episode(db, title, body.episode_id)
    await _not_banned(db, user.id)
    counts = {e: n for e, n in body.counts.items() if e in REACTIONS and n > 0}
    if not counts:
        return
    await enforce(redis, REACT_LIMIT, str(user.id), "Too many reactions. Take a breath.")
    at = min(body.at_sec, title.runtime_min * 60 + 60)
    scene = int(at // live.MOMENT_BIN_SEC)
    stmt = insert(ReactionBin).values(
        [
            {"title_id": title.id, "episode_key": episode_key, "bin": scene, "emoji": e, "count": n}
            for e, n in counts.items()
        ]
    )
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["title_id", "episode_key", "bin", "emoji"],
            set_={"count": ReactionBin.count + stmt.excluded.count},
        )
    )
    hour = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    hourly = insert(ReactionHour).values(
        [
            {
                "title_id": title.id,
                "episode_key": episode_key,
                "bin": scene,
                "emoji": e,
                "hour": hour,
                "count": n,
            }
            for e, n in counts.items()
        ]
    )
    await db.execute(
        hourly.on_conflict_do_update(
            index_elements=["title_id", "episode_key", "bin", "emoji", "hour"],
            set_={"count": ReactionHour.count + hourly.excluded.count},
        )
    )
    await db.commit()
    await live.add_reactions(redis, title.id, counts, at, settings.realtime_reaction_flush_ms)


async def export(db: AsyncSession, settings: Settings, user_id: uuid.UUID) -> CircleExport:
    """The account's own comments and blocks, for the account export (spec 13)."""
    comments = await db.scalars(
        select(CircleComment)
        .where(CircleComment.user_id == user_id)
        .order_by(CircleComment.created_at)
    )
    blocked = await db.scalars(
        select(UserBlock).where(UserBlock.blocker_id == user_id).order_by(UserBlock.created_at)
    )
    return CircleExport(
        comments=[
            ExportedComment(
                id=c.id,
                title_id=c.title_id,
                episode_id=c.episode_id,
                thread=c.thread,
                movie_time_sec=c.movie_time_sec,
                visibility=c.visibility,
                text=c.body,
                spoiler=c.spoiler,
                status=c.status,
                created_at=c.created_at.isoformat().replace("+00:00", "Z"),
            )
            for c in comments
        ],
        blocked=[
            BlockOut(
                id=block_id(settings, user_id, b.blocked_id),
                name=b.label,
                blocked_at=b.created_at.isoformat().replace("+00:00", "Z"),
            )
            for b in blocked
        ],
    )

"""Studio moderation of Movie Circles (spec 8.16 moderation queue, D-077). Moderators (and
admins) only, after a fresh authenticator check; every action is audit-logged.

- GET    /studio/moderation/comments?state=open|held|hidden   the queue, most reported first
- POST   /studio/moderation/comments/{id}                     hide, restore or dismiss
- GET    /studio/moderation/party-messages?state=open|held|hidden   reported party chat (D-084)
- POST   /studio/moderation/party-messages/{id}               hide, restore or dismiss
- GET    /studio/moderation/bans                              who may not post, until when
- POST   /studio/moderation/bans                              pause the author of a comment or a
                                                              party message (circles and party
                                                              chat alike)
- DELETE /studio/moderation/bans/{id}                         lift it early
- GET    /studio/moderation/blocked-words                     the merged list, by source
- POST   /studio/moderation/blocked-words                     add a word or phrase
- DELETE /studio/moderation/blocked-words/{word}              remove one added in Studio
- POST   /studio/moderation/blocked-words/test                try sample text against the list

Moderators see the comment, its reports and the author's display name, never an email
address: they need what was said, not who the person is outside Afterglow. Party rooms are
private: moderators see only messages someone in the room reported, never the rest of the chat
or who else was there.
"""

import hashlib
import hmac
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.auth.deps import SignedIn, require_roles
from app.modules.catalogue.models import Title
from app.modules.circles import filters, service, words
from app.modules.circles.models import BlockedWord, CircleBan, CircleComment, CircleReport
from app.modules.parties.models import Party, PartyMessage, PartyMessageReport
from app.modules.parties.service import emit
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/studio/moderation", tags=["studio"])
Moderator = Annotated[SignedIn, require_roles("moderator")]
State = Literal["open", "held", "hidden"]
MAX_BAN_DAYS = 365


class ReportCount(BaseModel):
    reason: str
    count: int


class QueueItem(BaseModel):
    id: str
    title_id: str
    title_name: str
    thread: str
    movie_time_sec: float
    text: str
    spoiler: bool
    visibility: str
    status: str
    author_name: str
    author_ref: str
    reports: list[ReportCount]
    notes: list[str]
    created_at: str


class Queue(BaseModel):
    items: list[QueueItem]


class PartyQueueItem(BaseModel):
    id: str
    party_id: str
    # The film the party was watching: context for the moderator, nothing about the room.
    title_name: str
    text: str
    status: str
    author_name: str
    author_ref: str
    reports: list[ReportCount]
    notes: list[str]
    created_at: str


class PartyQueue(BaseModel):
    items: list[PartyQueueItem]


class ActionIn(BaseModel):
    action: Literal["hide", "restore", "dismiss"]
    note: str = Field(default="", max_length=200)


class BanIn(BaseModel):
    # A circle comment id, or a party message id (pm_...).
    comment_id: str = Field(min_length=4, max_length=32)
    days: int = Field(ge=1, le=MAX_BAN_DAYS)
    reason: str = Field(min_length=1, max_length=200)


class BanOut(BaseModel):
    id: str
    name: str
    until: str
    reason: str


class BanList(BaseModel):
    items: list[BanOut]


WordSource = Literal["studio", "starter", "configured", "built_in"]


class BlockedWordOut(BaseModel):
    word: str
    kind: Literal["word", "phrase"]
    language: str
    # built_in and configured (CIRCLE_BLOCKED_WORDS) are fixed; the others can be removed.
    source: WordSource
    added_by: str | None
    created_at: str | None


class BlockedWords(BaseModel):
    items: list[BlockedWordOut]


class BlockedWordIn(BaseModel):
    word: str = Field(min_length=1, max_length=60)
    language: str = Field(default="", pattern=r"^([a-z]{2,3})?$")


class WordTestIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    # A word to try before adding it: checked as if it were already on the list.
    word: str = Field(default="", max_length=60)


class WordTestOut(BaseModel):
    refused: bool
    code: str | None
    message: str | None
    # The blocked words and phrases the text contains, as stored.
    matches: list[str]


def _iso(at: datetime) -> str:
    return at.isoformat().replace("+00:00", "Z")


def _ban_id(settings: Settings, user_id: uuid.UUID) -> str:
    mac = hmac.new(settings.secret_key.encode(), f"ban:{user_id}".encode(), hashlib.sha256)
    return "bn_" + mac.hexdigest()[:16]


async def _queue(db: AsyncSession, settings: Settings, state: State) -> Queue:
    stmt = select(CircleComment, Title.title).join(Title, Title.id == CircleComment.title_id)
    if state == "open":
        open_ids = select(CircleReport.comment_id).where(CircleReport.resolved_at.is_(None))
        stmt = stmt.where(CircleComment.id.in_(open_ids), CircleComment.status != "hidden")
    else:
        stmt = stmt.where(CircleComment.status == state)
    rows = (
        await db.execute(
            stmt.order_by(CircleComment.reports.desc(), CircleComment.created_at).limit(100)
        )
    ).all()
    ids = [c.id for c, _name in rows]
    counts: dict[str, list[ReportCount]] = {i: [] for i in ids}
    notes: dict[str, list[str]] = {i: [] for i in ids}
    if ids:
        for comment_id, reason, n in (
            await db.execute(
                select(CircleReport.comment_id, CircleReport.reason, func.count())
                .where(CircleReport.comment_id.in_(ids))
                .group_by(CircleReport.comment_id, CircleReport.reason)
                .order_by(func.count().desc())
            )
        ).all():
            counts[comment_id].append(ReportCount(reason=reason, count=int(n)))
        for comment_id, note in (
            await db.execute(
                select(CircleReport.comment_id, CircleReport.note).where(
                    CircleReport.comment_id.in_(ids), CircleReport.note != ""
                )
            )
        ).all():
            notes[comment_id].append(note)
    return Queue(
        items=[
            QueueItem(
                id=c.id,
                title_id=c.title_id,
                title_name=name,
                thread=c.thread,
                movie_time_sec=c.movie_time_sec,
                text=c.body,
                spoiler=c.spoiler,
                visibility=c.visibility,
                status=c.status,
                author_name=c.author_name,
                author_ref=service.author_id(settings, c.user_id),
                reports=counts[c.id],
                notes=notes[c.id][:5],
                created_at=_iso(c.created_at),
            )
            for c, name in rows
        ]
    )


@router.get("/comments", response_model=Queue)
async def queue(
    moderator: Moderator,
    db: DbSession,
    settings: AppSettings,
    response: Response,
    state: Annotated[State, Query()] = "open",
) -> Queue:
    response.headers["Cache-Control"] = "private, no-store"
    return await _queue(db, settings, state)


@router.post("/comments/{comment_id}", response_model=QueueItem)
async def act(
    comment_id: Annotated[str, Path(min_length=4, max_length=32)],
    body: ActionIn,
    moderator: Moderator,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> QueueItem:
    comment = await db.get(CircleComment, comment_id)
    if comment is None:
        raise AppError("COMMENT_NOT_FOUND", "That comment was not found.", 404)
    was = comment.status
    now = datetime.now(UTC)
    comment.status = "hidden" if body.action == "hide" else "visible"
    comment.moderated_by = moderator.user.id
    comment.moderated_at = now
    if body.action != "hide":
        # Reviewed and kept: the reports so far are answered and stop counting.
        comment.reports = 0
    await db.execute(
        update(CircleReport)
        .where(CircleReport.comment_id == comment.id, CircleReport.resolved_at.is_(None))
        .values(resolved_at=now, resolution=body.action)
    )
    await record(
        db,
        actor=moderator.user.id,
        action=f"circle.comment.{body.action}",
        target_type="circle_comment",
        target_id=comment.id,
        details={"from": was, "to": comment.status, "note": body.note},
    )
    await db.commit()
    if comment.status == "hidden" and was == "visible":
        await service.removed(redis, settings, comment.title_id, comment.id)
    title = await db.get(Title, comment.title_id)
    reports = await _queue(db, settings, "hidden" if comment.status == "hidden" else "open")
    found = next((i for i in reports.items if i.id == comment.id), None)
    if found is not None:
        return found
    return QueueItem(
        id=comment.id,
        title_id=comment.title_id,
        title_name=title.title if title else comment.title_id,
        thread=comment.thread,
        movie_time_sec=comment.movie_time_sec,
        text=comment.body,
        spoiler=comment.spoiler,
        visibility=comment.visibility,
        status=comment.status,
        author_name=comment.author_name,
        author_ref=service.author_id(settings, comment.user_id),
        reports=[],
        notes=[],
        created_at=_iso(comment.created_at),
    )


async def _party_queue(db: AsyncSession, settings: Settings, state: State) -> PartyQueue:
    stmt = (
        select(PartyMessage, Title.title)
        .join(Party, Party.id == PartyMessage.party_id)
        .join(Title, Title.id == Party.title_id)
        .where(PartyMessage.kind == "chat")
    )
    reported = select(PartyMessageReport.message_id)
    if state == "open":
        open_ids = reported.where(PartyMessageReport.resolved_at.is_(None))
        stmt = stmt.where(PartyMessage.id.in_(open_ids), PartyMessage.status != "hidden")
    else:
        # Only messages someone reported: a message the host or its author hid is not ours.
        stmt = stmt.where(PartyMessage.status == state, PartyMessage.id.in_(reported))
    rows = (
        await db.execute(
            stmt.order_by(PartyMessage.reports.desc(), PartyMessage.created_at).limit(100)
        )
    ).all()
    ids = [m.id for m, _name in rows]
    counts: dict[str, list[ReportCount]] = {i: [] for i in ids}
    notes: dict[str, list[str]] = {i: [] for i in ids}
    if ids:
        for message_id, reason, n in (
            await db.execute(
                select(PartyMessageReport.message_id, PartyMessageReport.reason, func.count())
                .where(PartyMessageReport.message_id.in_(ids))
                .group_by(PartyMessageReport.message_id, PartyMessageReport.reason)
                .order_by(func.count().desc())
            )
        ).all():
            counts[message_id].append(ReportCount(reason=reason, count=int(n)))
        for message_id, note in (
            await db.execute(
                select(PartyMessageReport.message_id, PartyMessageReport.note).where(
                    PartyMessageReport.message_id.in_(ids), PartyMessageReport.note != ""
                )
            )
        ).all():
            notes[message_id].append(note)
    return PartyQueue(
        items=[
            PartyQueueItem(
                id=m.id,
                party_id=m.party_id,
                title_name=name,
                text=m.body,
                status=m.status,
                author_name=m.author_name,
                author_ref=service.author_id(settings, m.user_id) if m.user_id else "",
                reports=counts[m.id],
                notes=notes[m.id][:5],
                created_at=_iso(m.created_at),
            )
            for m, name in rows
        ]
    )


@router.get("/party-messages", response_model=PartyQueue)
async def party_queue(
    moderator: Moderator,
    db: DbSession,
    settings: AppSettings,
    response: Response,
    state: Annotated[State, Query()] = "open",
) -> PartyQueue:
    response.headers["Cache-Control"] = "private, no-store"
    return await _party_queue(db, settings, state)


@router.post("/party-messages/{message_id}", response_model=PartyQueueItem)
async def party_act(
    message_id: Annotated[str, Path(min_length=4, max_length=32)],
    body: ActionIn,
    moderator: Moderator,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyQueueItem:
    message = await db.get(PartyMessage, message_id)
    reported = message is not None and (
        await db.scalar(
            select(PartyMessageReport.message_id)
            .where(PartyMessageReport.message_id == message.id)
            .limit(1)
        )
        is not None
    )
    # Moderators act only on what someone in the room reported.
    if message is None or message.kind != "chat" or not reported:
        raise AppError("MESSAGE_NOT_FOUND", "That message was not found.", 404)
    was = message.status
    at = datetime.now(UTC)
    message.status = "hidden" if body.action == "hide" else "visible"
    message.moderated_by = moderator.user.id
    message.moderated_at = at
    if body.action != "hide":
        message.reports = 0
    await db.execute(
        update(PartyMessageReport)
        .where(
            PartyMessageReport.message_id == message.id, PartyMessageReport.resolved_at.is_(None)
        )
        .values(resolved_at=at, resolution=body.action)
    )
    await record(
        db,
        actor=moderator.user.id,
        action=f"party.message.{body.action}",
        target_type="party_message",
        target_id=message.id,
        details={
            "party_id": message.party_id,
            "from": was,
            "to": message.status,
            "note": body.note,
        },
    )
    await db.commit()
    if message.status == "hidden" and was == "visible":
        await emit(
            redis, settings, message.party_id, {"type": "chat_removed", "message_id": message.id}
        )
    party = await db.get(Party, message.party_id)
    title = await db.get(Title, party.title_id) if party else None
    return PartyQueueItem(
        id=message.id,
        party_id=message.party_id,
        title_name=title.title if title else "",
        text=message.body,
        status=message.status,
        author_name=message.author_name,
        author_ref=service.author_id(settings, message.user_id) if message.user_id else "",
        reports=[],
        notes=[],
        created_at=_iso(message.created_at),
    )


async def _author_of(db: AsyncSession, item_id: str) -> tuple[uuid.UUID, str, str] | None:
    """The author of a circle comment or a reported party message: (user, name, kind)."""
    comment = await db.get(CircleComment, item_id)
    if comment is not None:
        return comment.user_id, comment.author_name, "comment_id"
    message = await db.get(PartyMessage, item_id)
    if message is None or message.user_id is None or message.kind != "chat":
        return None
    reported = await db.scalar(
        select(PartyMessageReport.message_id)
        .where(PartyMessageReport.message_id == message.id)
        .limit(1)
    )
    return (message.user_id, message.author_name, "message_id") if reported else None


@router.get("/bans", response_model=BanList)
async def bans(moderator: Moderator, db: DbSession, settings: AppSettings) -> BanList:
    rows = (
        await db.execute(
            select(CircleBan, User.display_name)
            .join(User, User.id == CircleBan.user_id)
            .where(CircleBan.until > func.now())
            .order_by(CircleBan.until)
        )
    ).all()
    return BanList(
        items=[
            BanOut(id=_ban_id(settings, b.user_id), name=name, until=_iso(b.until), reason=b.reason)
            for b, name in rows
        ]
    )


@router.post("/bans", response_model=BanOut, status_code=201)
async def ban(body: BanIn, moderator: Moderator, db: DbSession, settings: AppSettings) -> BanOut:
    author = await _author_of(db, body.comment_id)
    if author is None:
        raise AppError("COMMENT_NOT_FOUND", "That comment was not found.", 404)
    author_id, author_name, source = author
    if author_id == moderator.user.id:
        raise AppError("VALIDATION_ERROR", "You can’t pause your own posting.", 422)
    until = datetime.now(UTC) + timedelta(days=body.days)
    found = await db.get(CircleBan, author_id)
    if found is None:
        found = CircleBan(user_id=author_id, until=until, reason=body.reason)
        db.add(found)
    found.until, found.reason, found.banned_by = until, body.reason, moderator.user.id
    await record(
        db,
        actor=moderator.user.id,
        action="circle.ban",
        target_type="user",
        target_id=str(author_id),
        details={"days": body.days, "reason": body.reason, source: body.comment_id},
    )
    await db.commit()
    user = await db.get(User, author_id)
    return BanOut(
        id=_ban_id(settings, author_id),
        name=user.display_name if user else author_name,
        until=_iso(until),
        reason=body.reason,
    )


@router.delete("/bans/{ban_id}", status_code=204)
async def unban(
    ban_id: Annotated[str, Path(min_length=4, max_length=40)],
    moderator: Moderator,
    db: DbSession,
    settings: AppSettings,
) -> Response:
    for row in await db.scalars(select(CircleBan)):
        if hmac.compare_digest(_ban_id(settings, row.user_id), ban_id):
            await db.delete(row)
            await record(
                db,
                actor=moderator.user.id,
                action="circle.unban",
                target_type="user",
                target_id=str(row.user_id),
            )
            await db.commit()
            return Response(status_code=204)
    raise AppError("BAN_NOT_FOUND", "That ban was not found.", 404)


def _kind(word: str) -> Literal["word", "phrase"]:
    return "phrase" if " " in word else "word"


def _fixed(settings: Settings) -> dict[str, WordSource]:
    fixed: dict[str, WordSource] = {w: "built_in" for w in filters.BLOCKED_WORDS}
    fixed.update({p: "built_in" for p in filters.BLOCKED_PHRASES})
    fixed.update({w: "configured" for w in settings.circle_extra_words if w not in fixed})
    return fixed


def _normalised(word: str) -> str:
    found = filters.normalise(word)
    if len(found.replace(" ", "")) < 2:
        raise AppError("VALIDATION_ERROR", "Enter a word of at least two letters.", 422)
    if len(found) > 60:
        raise AppError("VALIDATION_ERROR", "Keep it to 60 letters.", 422)
    return found


@router.get("/blocked-words", response_model=BlockedWords)
async def blocked_words(
    moderator: Moderator, db: DbSession, settings: AppSettings, response: Response
) -> BlockedWords:
    response.headers["Cache-Control"] = "private, no-store"
    rows = (
        await db.execute(
            select(BlockedWord, User.display_name)
            .outerjoin(User, User.id == BlockedWord.added_by)
            .order_by(BlockedWord.word)
        )
    ).all()
    fixed = _fixed(settings)
    items = [
        BlockedWordOut(
            word=w,
            kind=_kind(w),
            language="",
            source=source,
            added_by=None,
            created_at=None,
        )
        for w, source in sorted(fixed.items())
    ]
    items += [
        BlockedWordOut(
            word=row.word,
            kind=_kind(row.word),
            language=row.language,
            source="starter" if row.starter else "studio",
            added_by=name,
            created_at=_iso(row.created_at),
        )
        for row, name in rows
        if row.word not in fixed
    ]
    return BlockedWords(items=items)


@router.post("/blocked-words", response_model=BlockedWordOut, status_code=201)
async def add_blocked_word(
    body: BlockedWordIn,
    moderator: Moderator,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> BlockedWordOut:
    word = _normalised(body.word)
    if word in _fixed(settings) or await db.get(BlockedWord, word) is not None:
        raise AppError("BLOCKED_WORD_EXISTS", f"“{word}” is already on the list.", 409)
    row = BlockedWord(
        word=word,
        kind=_kind(word),
        language=body.language,
        starter=False,
        added_by=moderator.user.id,
    )
    db.add(row)
    await record(
        db,
        actor=moderator.user.id,
        action="circle.blocked_word.added",
        target_type="blocked_word",
        target_id=word,
        details={"language": body.language},
    )
    await db.commit()
    await words.changed(redis)
    return BlockedWordOut(
        word=word,
        kind=_kind(word),
        language=body.language,
        source="studio",
        added_by=moderator.user.display_name,
        created_at=_iso(row.created_at),
    )


@router.post("/blocked-words/test", response_model=WordTestOut)
async def test_blocked_words(
    body: WordTestIn,
    moderator: Moderator,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> WordTestOut:
    listed = await words.current(db, redis, settings)
    if body.word.strip():
        candidate = words.split({_normalised(body.word)})
        listed = words.WordList(
            words=listed.words | candidate.words, phrases=listed.phrases | candidate.phrases
        )
    refusal = filters.check(body.text, listed.words, listed.phrases)
    return WordTestOut(
        refused=refusal is not None,
        code=refusal.code if refusal else None,
        message=refusal.message if refusal else None,
        matches=filters.matches(body.text, listed.words, listed.phrases),
    )


@router.delete("/blocked-words/{word}", status_code=204)
async def remove_blocked_word(
    word: Annotated[str, Path(min_length=1, max_length=80)],
    moderator: Moderator,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    key = filters.normalise(word)
    if key in _fixed(settings):
        raise AppError(
            "BLOCKED_WORD_FIXED",
            "This word is built in or set in the server’s configuration: it can’t be removed "
            "in Studio.",
            409,
        )
    row = await db.get(BlockedWord, key)
    if row is None:
        raise AppError("BLOCKED_WORD_NOT_FOUND", "That word is not on the list.", 404)
    await db.delete(row)
    await record(
        db,
        actor=moderator.user.id,
        action="circle.blocked_word.removed",
        target_type="blocked_word",
        target_id=key,
        details={"starter": row.starter, "language": row.language},
    )
    await db.commit()
    await words.changed(redis)
    return Response(status_code=204)

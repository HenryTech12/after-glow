"""Party chat (spec 8.9, D-080): the same filters, managed blocked words, duplicate check,
slow mode, rate limits, reports and blocks as Movie Circles, over the party channel.

A member muted by the host cannot post. Messages by people the viewer blocked are never sent
to them, here or over the socket (the gateway filters on the author id the event carries).
"""

import secrets
from datetime import timedelta

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.audit.service import record
from app.modules.circles import filters, words
from app.modules.circles import service as circles
from app.modules.circles.models import UserBlock
from app.modules.circles.schemas import BlockOut
from app.modules.parties import presence
from app.modules.parties.models import PartyMember, PartyMessage, PartyMessageReport
from app.modules.parties.schemas import (
    REACTIONS,
    MessageIn,
    MessageReportIn,
    PartyMessageOut,
    Person,
    ReplyTo,
)
from app.modules.parties.service import (
    Me,
    _require_in_room,
    _require_open,
    current_playback,
    emit,
    find,
    iso,
    now,
    person_id,
)
from app.modules.profiles.models import Profile

HISTORY = 200
DUPLICATE_MINUTES = 2
REPORT_LIMIT = Limit("party_report", 20, 3600)
BLOCK_LIMIT = Limit("party_block", 30, 3600)
REACTION_LIMIT = Limit("party_reaction", 60, 60)


def _out(
    settings: Settings, m: PartyMessage, by: dict[str, PartyMessage], me: Me
) -> PartyMessageOut:
    reply = by.get(m.reply_to_id or "")
    return PartyMessageOut(
        id=m.id,
        party_id=m.party_id,
        kind=m.kind,
        author=Person(
            id=person_id(settings, m.profile_id),
            name=m.author_name,
            avatar=m.author_avatar or "ember",
        )
        if m.profile_id
        else None,
        text=m.body,
        reply_to=ReplyTo(id=reply.id, author=reply.author_name, text=reply.body[:80])
        if reply is not None and reply.status == "visible"
        else None,
        created_at=iso(m.created_at),
        mine=m.user_id == me.user.id,
    )


async def history(
    db: AsyncSession, settings: Settings, me: Me, party_id: str
) -> list[PartyMessageOut]:
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    blocked = await circles.blocked_by(db, me.user.id)
    rows = list(
        await db.scalars(
            select(PartyMessage)
            .where(PartyMessage.party_id == p.id, PartyMessage.status == "visible")
            .order_by(PartyMessage.created_at.desc())
            .limit(HISTORY)
        )
    )
    rows.reverse()
    by = {m.id: m for m in rows}
    return [
        _out(settings, m, by, me) for m in rows if m.user_id is None or m.user_id not in blocked
    ]


async def post(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, body: MessageIn
) -> PartyMessageOut:
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    _require_open(p)
    if me.user.email_verified_at is None:
        raise AppError("EMAIL_NOT_VERIFIED", "Confirm your email address to chat.", 403)
    member = await db.get(PartyMember, (p.id, me.profile.id))
    if member is not None and member.muted:
        raise AppError("PARTY_MUTED", "The host has muted you in this party.", 403)
    until = await circles.paused_until(db, me.user.id)
    if until is not None:
        raise AppError(
            "CHAT_PAUSED",
            "A moderator has paused your posting for a while.",
            403,
            details={"until": until.isoformat().replace("+00:00", "Z")},
        )
    text = body.text.strip()
    if not text:
        raise AppError("VALIDATION_ERROR", "Write a message first.", 422)
    managed = await words.current(db, redis, settings)
    refusal = filters.check(text, managed.words, managed.phrases)
    if refusal is not None:
        raise AppError(refusal.code, refusal.message, 422)
    fingerprint = filters.fingerprint(text)
    repeat = await db.scalar(
        select(PartyMessage.id).where(
            PartyMessage.party_id == p.id,
            PartyMessage.user_id == me.user.id,
            PartyMessage.fingerprint == fingerprint,
            PartyMessage.created_at > now() - timedelta(minutes=DUPLICATE_MINUTES),
        )
    )
    if repeat is not None:
        raise AppError("COMMENT_DUPLICATE", "You just sent that. Write something new.", 422)
    key = f"party:slow:{me.user.id}"
    if not await redis.set(key, "1", nx=True, ex=settings.party_chat_slow_mode_seconds):
        raise AppError(
            "SLOW_MODE",
            "Slow down a little: one message every couple of seconds.",
            429,
            details={"retry_after_sec": max(int(await redis.ttl(key)), 1)},
        )
    await enforce(
        redis,
        Limit("party_chat", settings.party_chat_per_minute, 60),
        str(me.user.id),
        "You’re sending a lot of messages. Take a breath and try again.",
    )
    reply: PartyMessage | None = None
    if body.reply_to:
        reply = await db.get(PartyMessage, body.reply_to)
        if reply is None or reply.party_id != p.id or reply.status != "visible":
            reply = None
    message = PartyMessage(
        id="pm_" + secrets.token_urlsafe(12),
        party_id=p.id,
        user_id=me.user.id,
        profile_id=me.profile.id,
        author_name=me.profile.name,
        author_avatar=me.profile.avatar,
        kind="chat",
        body=text,
        fingerprint=fingerprint,
        reply_to_id=reply.id if reply else None,
        created_at=now(),
    )
    db.add(message)
    await db.commit()
    by = {reply.id: reply} if reply else {}
    out = _out(settings, message, by, me)
    await emit(
        redis,
        settings,
        p.id,
        {
            "type": "chat",
            "message": out.model_copy(update={"mine": False}).model_dump(),
            # For the gateway's block filter only: never sent to clients.
            "user": circles.author_id(settings, me.user.id),
        },
    )
    return out


async def _message(db: AsyncSession, me: Me, party_id: str, message_id: str) -> PartyMessage:
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    m = await db.get(PartyMessage, message_id)
    if m is None or m.party_id != p.id or m.kind != "chat" or m.status != "visible":
        raise AppError("MESSAGE_NOT_FOUND", "That message is no longer there.", 404)
    return m


async def hide(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, message_id: str
) -> None:
    """Host moderation: the host hides a message for everyone."""
    _p, role = await find(db, party_id, me)
    if role != "host":
        raise AppError("PARTY_HOST_ONLY", "Only the host can do that.", 403)
    m = await _message(db, me, party_id, message_id)
    m.status = "hidden"
    await record(
        db,
        actor=me.user.id,
        action="party.message_hide",
        target_type="party",
        target_id=party_id,
        details={"message": m.id},
    )
    await db.commit()
    await emit(redis, settings, party_id, {"type": "chat_removed", "message_id": m.id})


async def report(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    party_id: str,
    message_id: str,
    body: MessageReportIn,
) -> None:
    m = await _message(db, me, party_id, message_id)
    if m.user_id == me.user.id:
        raise AppError("VALIDATION_ERROR", "You can delete your own message instead.", 422)
    await enforce(redis, REPORT_LIMIT, str(me.user.id))
    db.add(
        PartyMessageReport(
            message_id=m.id, reporter_id=me.user.id, reason=body.reason, note=body.note
        )
    )
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return
    m.reports += 1
    held = m.status == "visible" and m.reports >= settings.party_report_hold
    if held:
        # Hidden for everyone until a moderator looks (Studio moderation queue, D-084).
        m.status = "held"
    await record(
        db,
        actor=me.user.id,
        action="party.message_report",
        target_type="party",
        target_id=party_id,
        details={"message": m.id, "reason": body.reason},
    )
    await db.commit()
    if held:
        await emit(redis, settings, party_id, {"type": "chat_removed", "message_id": m.id})


async def delete_own(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, message_id: str
) -> None:
    m = await _message(db, me, party_id, message_id)
    if m.user_id != me.user.id:
        raise AppError("MESSAGE_NOT_FOUND", "That message is no longer there.", 404)
    m.status = "hidden"
    await db.commit()
    await emit(redis, settings, party_id, {"type": "chat_removed", "message_id": m.id})


async def block_author(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, message_id: str
) -> BlockOut:
    """The same block as in Movie Circles: one list, everywhere (spec 8.10)."""
    m = await _message(db, me, party_id, message_id)
    if m.user_id is None or m.user_id == me.user.id:
        raise AppError("VALIDATION_ERROR", "You can’t block yourself.", 422)
    await enforce(redis, BLOCK_LIMIT, str(me.user.id))
    await db.execute(
        insert(UserBlock)
        .values(blocker_id=me.user.id, blocked_id=m.user_id, label=m.author_name[:40])
        .on_conflict_do_nothing()
    )
    await db.commit()
    row = await db.get(UserBlock, (me.user.id, m.user_id))
    assert row is not None
    return BlockOut(
        id=circles.block_id(settings, me.user.id, m.user_id),
        name=row.label,
        blocked_at=iso(row.created_at),
    )


async def react(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, emoji: str
) -> None:
    if emoji not in REACTIONS:
        raise AppError("VALIDATION_ERROR", "Pick one of the reactions.", 422)
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    _require_open(p)
    await enforce(redis, REACTION_LIMIT, str(me.user.id))
    profile = await db.get(Profile, me.profile.id)
    at = current_playback(p, now(), 86_400).position_sec
    await presence.react(redis, p.id, emoji, at)
    from app.realtime import bus

    await bus.send_transient(
        redis,
        f"party:{p.id}",
        {
            "type": "reaction",
            "channel": f"party:{p.id}",
            "emoji": emoji,
            "by": person_id(settings, me.profile.id),
            "name": profile.name if profile else "",
            "at_sec": round(at, 1),
        },
    )

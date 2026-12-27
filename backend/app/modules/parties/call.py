"""The party call (D-081): voice and camera through LiveKit, beside the film, never instead
of it.

- Only members in the room get a token; kids profiles get none (no call for kids).
- Camera and mic start off. A token allows the microphone; the camera is allowed only while
  the person holds one of the party's camera slots (PARTY_VIDEO_SLOTS), claimed when they
  turn their camera on and given back when they turn it off or leave. The SFU enforces it:
  without a slot, LiveKit refuses to publish a camera track.
- The host can mute someone's microphone (or camera), mute everyone, and remove someone
  (they leave the call and the party). Lock the room = no new joins (service.patch).
- No recording: tokens never grant it, and nothing here starts an egress.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import httpx
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.integrations.rtc import CallProvider, CallUnavailable, Grant, provider_from_settings
from app.modules.audit.service import record
from app.modules.parties import presence
from app.modules.parties.schemas import CallTokenOut
from app.modules.parties.service import (
    Me,
    _member,
    _require_host,
    _require_in_room,
    _require_open,
    find,
    iso,
    person_id,
)

log = logging.getLogger(__name__)
TOKEN_LIMIT = Limit("party_call_token", 30, 300)
CONTROL_LIMIT = Limit("party_call_control", 60, 60)

_provider: CallProvider | None = None


def configure(provider: CallProvider | None) -> None:
    """Set by the API at startup (and by tests); the beat worker makes its own per call."""
    global _provider
    _provider = provider


@asynccontextmanager
async def _sfu(settings: Settings) -> AsyncIterator[CallProvider | None]:
    if _provider is not None:
        yield _provider
        return
    async with httpx.AsyncClient() as client:
        yield provider_from_settings(settings, client)


def room_name(party_id: str) -> str:
    return f"party-{party_id}"


def _allowed(settings: Settings, me: Me) -> None:
    if not settings.livekit_url:
        raise AppError("CALL_OFF", "Calls are switched off right now.", 503)
    if me.profile.kids:
        raise AppError("CALL_NOT_FOR_KIDS", "Video and voice calls are off on kids profiles.", 403)


async def token(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str
) -> CallTokenOut:
    _allowed(settings, me)
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    _require_open(p)
    await enforce(redis, TOKEN_LIMIT, str(me.user.id))
    identity = person_id(settings, me.profile.id)
    holders = await presence.cameras(redis, p.id)
    camera = str(me.profile.id) in holders
    async with _sfu(settings) as sfu:
        if sfu is None:
            raise AppError("CALL_OFF", "Calls are switched off right now.", 503)
        jwt = sfu.token(
            Grant(
                room=room_name(p.id),
                identity=identity,
                name=me.profile.name,
                camera=camera,
                seconds=settings.livekit_token_seconds,
            )
        )
        url = sfu.url
    return CallTokenOut(
        url=url,
        token=jwt,
        room=room_name(p.id),
        identity=identity,
        can_video=camera,
        expires_at=iso(datetime.now(UTC) + timedelta(seconds=settings.livekit_token_seconds)),
    )


async def camera(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str, on: bool
) -> bool:
    """Claims (or gives back) a camera slot; returns whether the camera may be on."""
    _allowed(settings, me)
    p, role = await find(db, party_id, me)
    _require_in_room(role)
    _require_open(p)
    await enforce(redis, CONTROL_LIMIT, str(me.user.id))
    member = str(me.profile.id)
    if on:
        granted = await presence.claim_camera(redis, p.id, member, p.video_slots)
        if not granted:
            raise AppError(
                "CALL_VIDEO_FULL",
                f"{p.video_slots} cameras are on already. You can still talk.",
                409,
                details={"video_slots": p.video_slots},
            )
    else:
        await presence.release_camera(redis, p.id, member)
        granted = False
    async with _sfu(settings) as sfu:
        if sfu is not None:
            try:
                await sfu.set_camera(room_name(p.id), person_id(settings, me.profile.id), granted)
            except CallUnavailable as exc:
                if on:
                    await presence.release_camera(redis, p.id, member)
                    raise AppError(
                        "CALL_UNAVAILABLE", "The call service didn’t answer. Try again.", 503
                    ) from exc
                log.warning("camera release not applied: %s", exc)
    return granted


async def host_mute(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    me: Me,
    party_id: str,
    member: str,
    track: str,
) -> int:
    _allowed(settings, me)
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    await enforce(redis, CONTROL_LIMIT, str(me.user.id))
    target = await _member(db, settings, p, member)
    identity = person_id(settings, target.profile_id)
    if track == "video":
        await presence.release_camera(redis, p.id, str(target.profile_id))
    async with _sfu(settings) as sfu:
        if sfu is None:
            raise AppError("CALL_OFF", "Calls are switched off right now.", 503)
        try:
            muted = await sfu.mute(room_name(p.id), identity, track)
            if track == "video":
                await sfu.set_camera(room_name(p.id), identity, False)
        except CallUnavailable as exc:
            raise AppError(
                "CALL_UNAVAILABLE", "The call service didn’t answer. Try again.", 503
            ) from exc
    await record(
        db, actor=me.user.id, action=f"party.call_mute_{track}", target_type="party", target_id=p.id
    )
    await db.commit()
    return muted


async def mute_all(
    db: AsyncSession, redis: Redis, settings: Settings, me: Me, party_id: str
) -> int:
    _allowed(settings, me)
    p, role = await find(db, party_id, me)
    _require_host(role)
    _require_open(p)
    await enforce(redis, CONTROL_LIMIT, str(me.user.id))
    async with _sfu(settings) as sfu:
        if sfu is None:
            raise AppError("CALL_OFF", "Calls are switched off right now.", 503)
        try:
            muted = await sfu.mute_all(room_name(p.id), person_id(settings, me.profile.id))
        except CallUnavailable as exc:
            raise AppError(
                "CALL_UNAVAILABLE", "The call service didn’t answer. Try again.", 503
            ) from exc
    await record(
        db, actor=me.user.id, action="party.call_mute_all", target_type="party", target_id=p.id
    )
    await db.commit()
    return muted


async def kick(settings: Settings, party_id: str, identity: str) -> None:
    """Best effort: someone removed from the party leaves the call too (their token is also
    refused from now on, since they are no longer in the room)."""
    if not settings.livekit_url:
        return
    async with _sfu(settings) as sfu:
        if sfu is None:
            return
        try:
            await sfu.remove(room_name(party_id), identity)
        except CallUnavailable as exc:
            log.warning("call kick not applied: %s", exc)


async def close_room(settings: Settings, party_id: str) -> None:
    if not settings.livekit_url:
        return
    async with _sfu(settings) as sfu:
        if sfu is None:
            return
        try:
            await sfu.close(room_name(party_id))
        except CallUnavailable as exc:
            log.warning("call room not closed: %s", exc)

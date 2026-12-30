"""Playback (spec 8.7, D-075). The API never carries video: it decides who may play, and hands
the player media-edge URLs with a short-lived token scoped to one title's cut.

- POST   /playback/{title}                    start: authorise, claim a stream, list sources
- POST   /playback/sessions/{id}/heartbeat     every PLAYBACK_HEARTBEAT_SECONDS: authorise
                                               again, keep the stream, take the next token,
                                               hand in a quality-of-experience batch
- POST   /playback/sessions/{id}/end           the player stopped (a beacon as the page goes)
- PUT    /me/playback-preferences              the profile's subtitle language

Heartbeats and ends prove themselves with the session key from the start answer (only that
player holds it), so they need no CSRF header and can be sent while a page unloads. An end
comes as a beacon (navigator.sendBeacon), the one request a closing page reliably gets out:
it is sent as text/plain, so no preflight stands in its way, and its body is read as JSON
whatever its content type.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import CurrentProfile, CurrentViewer, DeviceViewer
from app.modules.catalogue.router import TitleKey, ViewerScope, city_of, scope_of
from app.modules.playback import service
from app.modules.playback.schemas import (
    EndIn,
    HeartbeatIn,
    HeartbeatOut,
    PlaybackSessionOut,
    PreferencesIn,
    PreferencesOut,
    StartIn,
)

router = APIRouter(prefix=API_PREFIX, tags=["playback"])

# Starting is cheap to ask for and costs a stream slot check each time: enough for a viewer
# zapping between titles, not for a script.
START_LIMIT = Limit("playback-start", 30, 60)
BEAT_LIMIT = Limit("playback-beat", 20, 60)

SessionId = Annotated[str, Path(pattern=r"^ps_[0-9a-f]{24}$")]


@router.post("/playback/{key}", response_model=PlaybackSessionOut)
async def start(
    key: TitleKey,
    request: Request,
    response: Response,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    viewer: CurrentViewer,
    scope: ViewerScope,
    body: StartIn | None = None,
) -> PlaybackSessionOut:
    subject = str(viewer.user.id) if viewer.user else client_ip(request)
    await enforce(redis, START_LIMIT, subject)
    response.headers["Cache-Control"] = "no-store"
    return await service.start(
        db,
        redis,
        settings,
        viewer,
        scope,
        key,
        body.episode_id if body else None,
        request.headers.get("user-agent", ""),
        body.engine if body else "mse",
        city_of(request, settings),
        body.party_id if body else None,
        subject,
        client_ip(request),
    )


@router.post("/playback/sessions/{session_id}/heartbeat", response_model=HeartbeatOut)
async def heartbeat(
    session_id: SessionId,
    body: HeartbeatIn,
    request: Request,
    response: Response,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    viewer: DeviceViewer,
) -> HeartbeatOut:
    await enforce(redis, BEAT_LIMIT, session_id)
    scope = await scope_of(request, viewer, db, settings)
    response.headers["Cache-Control"] = "no-store"
    return await service.heartbeat(
        db,
        redis,
        settings,
        viewer,
        scope,
        session_id,
        body.key,
        body.qoe,
        body.playing,
        body.position_sec,
    )


async def end_body(request: Request) -> EndIn:
    """The end's JSON body, as application/json (fetch) or text/plain (a beacon)."""
    raw = await request.body()
    if len(raw) > 16 * 1024:
        raise RequestValidationError([{"type": "too_long", "loc": ("body",), "msg": "too long"}])
    try:
        return EndIn.model_validate_json(raw or b"null")
    except ValidationError as err:
        raise RequestValidationError(
            [{**e, "loc": ("body", *e["loc"])} for e in err.errors(include_url=False)]
        ) from None


# Documented inline (the body is read by end_body, not by FastAPI); QoeBatch, which it refers
# to, is listed under components through the heartbeat.
_END_SCHEMA = EndIn.model_json_schema(ref_template="#/components/schemas/{model}")
_END_SCHEMA.pop("$defs", None)
_END_BODY = {"schema": _END_SCHEMA}


@router.post(
    "/playback/sessions/{session_id}/end",
    status_code=204,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": _END_BODY, "text/plain": _END_BODY},
        }
    },
)
async def end(
    session_id: SessionId,
    body: Annotated[EndIn, Depends(end_body)],
    db: DbSession,
    redis: RedisClient,
    viewer: DeviceViewer,
) -> Response:
    await enforce(redis, BEAT_LIMIT, session_id)
    await service.end(db, redis, viewer, session_id, body.key, body.qoe, body.position_sec)
    return Response(status_code=204)


@router.put("/me/playback-preferences", response_model=PreferencesOut)
async def preferences(
    body: PreferencesIn, db: DbSession, watching: CurrentProfile
) -> PreferencesOut:
    await service.set_subtitle_language(db, watching.profile, body.subtitle_language)
    return PreferencesOut(subtitle_language=body.subtitle_language)

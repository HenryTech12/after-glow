"""Watch parties (spec 8.9, D-080, D-081). Accounts only, with a profile chosen.

- GET    /parties?tab=invites|live|upcoming|hosting|past    the hub's tabs
- GET    /parties/home                                       Home: live now and a soon invite
- GET    /parties/people                                     people you can invite by name
- POST   /parties                                            start a party
- POST   /parties/join                                       join with a code (Idempotency-Key)
- GET    /parties/{id}                                       one party you are part of
- PATCH  /parties/{id}                                       host: lock, approvals, control, time
- POST   /parties/{id}/invite | accept | decline | leave | code | transfer | cancel | end
- POST   /parties/{id}/watch-again
- PUT    /parties/{id}/reminder
- DELETE /parties/{id}/members/{member}                      host: remove someone
- PUT    /parties/{id}/members/{member}/mute                 host: mute someone in chat
- POST   /parties/{id}/requests/{member}/{approve|decline}   host: answer a code join
- PUT    /parties/{id}/playback                              host: play, pause, seek
- GET    /parties/{id}/messages, POST /parties/{id}/messages chat
- DELETE /parties/{id}/messages/{mid}                        your own, or the host's hide
- POST   /parties/{id}/messages/{mid}/report | block-author
- POST   /parties/{id}/reactions
- POST   /parties/{id}/call/token                            LiveKit access for this member
- PUT    /parties/{id}/call/camera                           claim or give back a camera slot
- POST   /parties/{id}/call/mute, /parties/{id}/call/mute-all   host controls
"""

import json
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Path, Query, Request, Response
from pydantic import BaseModel

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.modules.auth.deps import CurrentProfile
from app.modules.catalogue.router import ViewerScope
from app.modules.circles.schemas import BlockOut
from app.modules.email.service import Enqueue
from app.modules.parties import call, chat, service
from app.modules.parties.schemas import (
    CallMuteIn,
    CallTokenOut,
    Invitees,
    JoinIn,
    JoinOut,
    MessageIn,
    MessageList,
    MessageReportIn,
    MuteIn,
    PartyHome,
    PartyIn,
    PartyList,
    PartyMessageOut,
    PartyOut,
    PartyPatch,
    PartyPlayback,
    PartyTab,
    PeopleList,
    Person,
    PlaybackIn,
    ReactionIn,
    ReminderIn,
    TransferIn,
)

router = APIRouter(prefix=f"{API_PREFIX}/parties", tags=["parties"])
PartyId = Annotated[str, Path(min_length=4, max_length=24, pattern=r"^pt_[A-Za-z0-9_-]+$")]
MemberId = Annotated[str, Path(min_length=4, max_length=40, pattern=r"^pp_[0-9a-f]+$")]
MessageId = Annotated[str, Path(min_length=4, max_length=32, pattern=r"^pm_[A-Za-z0-9_-]+$")]
NO_STORE = {"Cache-Control": "private, no-store"}
IDEMPOTENCY_SECONDS = 24 * 3600


def _me(who: CurrentProfile, scope: ViewerScope) -> service.Me:
    return service.me_of(who.user, who.profile, scope)


Me = Annotated[service.Me, Depends(_me)]


def _enqueue(request: Request) -> Enqueue:
    enqueue: Enqueue = request.app.state.email_enqueue
    return enqueue


def _ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


class CameraIn(BaseModel):
    on: bool


class CameraOut(BaseModel):
    on: bool


class MutedOut(BaseModel):
    muted: int


@router.get("", response_model=PartyList)
async def list_parties(
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
    tab: Annotated[PartyTab, Query()],
) -> PartyList:
    response.headers.update(NO_STORE)
    return PartyList(items=await service.listing(db, redis, settings, me, tab))


@router.get("/home", response_model=PartyHome)
async def party_home(
    me: Me, db: DbSession, redis: RedisClient, settings: AppSettings, response: Response
) -> PartyHome:
    response.headers.update(NO_STORE)
    live, invite = await service.home(db, redis, settings, me)
    return PartyHome(live=live, invite=invite)


@router.get("/people", response_model=PeopleList)
async def people(me: Me, db: DbSession, settings: AppSettings, response: Response) -> PeopleList:
    response.headers.update(NO_STORE)
    return PeopleList(
        items=[
            Person(id=cid, name=name, avatar=avatar)
            for cid, _user, name, avatar in await service.contacts(db, settings, me)
        ]
    )


@router.post("", response_model=PartyOut, status_code=201)
async def create(
    me: Me,
    body: PartyIn,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.create(db, redis, settings, _enqueue(request), me, body)


@router.post("/join", response_model=JoinOut)
async def join(
    me: Me,
    body: JoinIn,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    idempotency_key: Annotated[str | None, Header(max_length=100)] = None,
) -> JoinOut:
    if not idempotency_key or len(idempotency_key) < 8:
        raise AppError("IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.", 400)
    key = f"party:join:idem:{me.user.id}:{me.profile.id}:{idempotency_key}"
    seen = await redis.get(key)
    if seen is not None:
        party_id, status = json.loads(seen)
        p, role = await service.find(db, party_id, me)
        return JoinOut(
            party=await service.view(db, redis, settings, p, role, me),
            status="joined" if role in ("host", "member") else status,
        )
    out = await service.join_with_code(db, redis, settings, me, body.code, _ip(request))
    await redis.set(key, json.dumps([out.party.id, out.status]), ex=IDEMPOTENCY_SECONDS)
    return out


@router.get("/{party_id}", response_model=PartyOut)
async def get_party(
    party_id: PartyId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
) -> PartyOut:
    response.headers.update(NO_STORE)
    p, role = await service.find(db, party_id, me)
    return await service.view(db, redis, settings, p, role, me)


@router.patch("/{party_id}", response_model=PartyOut)
async def patch_party(
    party_id: PartyId,
    body: PartyPatch,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.patch(db, redis, settings, me, party_id, body)


@router.post("/{party_id}/invite", response_model=PartyOut)
async def invite(
    party_id: PartyId,
    body: Invitees,
    me: Me,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.invite(db, redis, settings, _enqueue(request), me, party_id, body)


@router.post("/{party_id}/accept", response_model=PartyOut)
async def accept(
    party_id: PartyId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> PartyOut:
    return await service.accept(db, redis, settings, me, party_id)


@router.post("/{party_id}/decline", status_code=204)
async def decline(
    party_id: PartyId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> Response:
    await service.decline(db, redis, settings, me, party_id)
    return Response(status_code=204)


@router.post("/{party_id}/leave", status_code=204)
async def leave(
    party_id: PartyId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> Response:
    await service.leave(db, redis, settings, me, party_id)
    return Response(status_code=204)


@router.post("/{party_id}/code", response_model=PartyOut)
async def regenerate(
    party_id: PartyId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> PartyOut:
    return await service.regenerate(db, redis, settings, me, party_id)


@router.post("/{party_id}/transfer", response_model=PartyOut)
async def transfer(
    party_id: PartyId,
    body: TransferIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.transfer(db, redis, settings, me, party_id, body.member_id)


@router.post("/{party_id}/cancel", response_model=PartyOut)
async def cancel(
    party_id: PartyId,
    me: Me,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.end_or_cancel(
        db, redis, settings, _enqueue(request), me, party_id, "cancel"
    )


@router.post("/{party_id}/end", response_model=PartyOut)
async def end(
    party_id: PartyId,
    me: Me,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.end_or_cancel(db, redis, settings, _enqueue(request), me, party_id, "end")


@router.post("/{party_id}/watch-again", response_model=PartyOut, status_code=201)
async def watch_again(
    party_id: PartyId,
    me: Me,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.watch_again(db, redis, settings, _enqueue(request), me, party_id)


@router.put("/{party_id}/reminder", response_model=PartyOut)
async def reminder(
    party_id: PartyId,
    body: ReminderIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.set_reminder(db, redis, settings, me, party_id, body.on)


@router.delete("/{party_id}/members/{member}", response_model=PartyOut)
async def remove_member(
    party_id: PartyId,
    member: MemberId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.remove(db, redis, settings, me, party_id, member)


@router.put("/{party_id}/members/{member}/mute", response_model=PartyOut)
async def mute_member(
    party_id: PartyId,
    member: MemberId,
    body: MuteIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.set_muted(db, redis, settings, me, party_id, member, body.muted)


@router.post("/{party_id}/requests/{member}/{answer}", response_model=PartyOut)
async def answer_request(
    party_id: PartyId,
    member: MemberId,
    answer: Literal["approve", "decline"],
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyOut:
    return await service.answer_request(
        db, redis, settings, me, party_id, member, answer == "approve"
    )


@router.put("/{party_id}/playback", response_model=PartyPlayback)
async def playback(
    party_id: PartyId,
    body: PlaybackIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyPlayback:
    return await service.set_playback(
        db, redis, settings, me, party_id, body.position_sec, body.playing
    )


@router.get("/{party_id}/messages", response_model=MessageList)
async def messages(
    party_id: PartyId, me: Me, db: DbSession, settings: AppSettings, response: Response
) -> MessageList:
    response.headers.update(NO_STORE)
    return MessageList(items=await chat.history(db, settings, me, party_id))


@router.post("/{party_id}/messages", response_model=PartyMessageOut, status_code=201)
async def send_message(
    party_id: PartyId,
    body: MessageIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartyMessageOut:
    return await chat.post(db, redis, settings, me, party_id, body)


@router.delete("/{party_id}/messages/{message_id}", status_code=204)
async def delete_message(
    party_id: PartyId,
    message_id: MessageId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    _p, role = await service.find(db, party_id, me)
    if role == "host":
        await chat.hide(db, redis, settings, me, party_id, message_id)
    else:
        await chat.delete_own(db, redis, settings, me, party_id, message_id)
    return Response(status_code=204)


@router.post("/{party_id}/messages/{message_id}/report", status_code=204)
async def report_message(
    party_id: PartyId,
    message_id: MessageId,
    body: MessageReportIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    await chat.report(db, redis, settings, me, party_id, message_id, body)
    return Response(status_code=204)


@router.post("/{party_id}/messages/{message_id}/block-author", response_model=BlockOut)
async def block_author(
    party_id: PartyId,
    message_id: MessageId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> BlockOut:
    return await chat.block_author(db, redis, settings, me, party_id, message_id)


@router.post("/{party_id}/reactions", status_code=204)
async def react(
    party_id: PartyId,
    body: ReactionIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    await chat.react(db, redis, settings, me, party_id, body.emoji)
    return Response(status_code=204)


@router.post("/{party_id}/call/token", response_model=CallTokenOut)
async def call_token(
    party_id: PartyId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
) -> CallTokenOut:
    response.headers.update(NO_STORE)
    return await call.token(db, redis, settings, me, party_id)


@router.put("/{party_id}/call/camera", response_model=CameraOut)
async def call_camera(
    party_id: PartyId,
    body: CameraIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> CameraOut:
    return CameraOut(on=await call.camera(db, redis, settings, me, party_id, body.on))


@router.post("/{party_id}/call/mute", response_model=MutedOut)
async def call_mute(
    party_id: PartyId,
    body: CallMuteIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> MutedOut:
    return MutedOut(
        muted=await call.host_mute(db, redis, settings, me, party_id, body.member_id, body.track)
    )


@router.post("/{party_id}/call/mute-all", response_model=MutedOut)
async def call_mute_all(
    party_id: PartyId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> MutedOut:
    return MutedOut(muted=await call.mute_all(db, redis, settings, me, party_id))

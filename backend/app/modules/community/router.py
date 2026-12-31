"""Community (spec 8.10, Increment 11, D-135 to D-140).

- GET  /groups?scope=mine|discover, POST /groups, GET /groups/{id}
- POST /groups/{id}/join {token?}, /leave, /invite (a new invite link)
- GET  /groups/{id}/members; PUT .../members/{person}/role; DELETE .../members/{person}
- GET/POST /groups/{id}/posts; DELETE .../posts/{post}; PUT .../posts/{post}/vote, /side
- GET/POST /groups/{id}/posts/{post}/replies
- GET  /groups/{id}/watchlist; PUT/DELETE .../watchlist/{title}
- GET  /groups/{id}/events?since=   the group channel's events, for when sockets don't work
- GET  /people; PUT/DELETE /people/{person}/follow, /block, /mute; GET /me/safety
- GET  /titles/{id}/reviews; GET /titles/{id}/my-review; PUT /titles/{id}/rating, /review;
  DELETE /titles/{id}/review
- POST /reports
- GET  /studio/moderation; POST /studio/moderation/{report}   (moderators)
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import CurrentProfile, CurrentViewer, SignedIn, require_roles
from app.modules.catalogue.router import TitleKey, ViewerScope
from app.modules.community import service
from app.modules.community.schemas import (
    FollowedPerson,
    GroupIn,
    GroupOut,
    Groups,
    JoinIn,
    Members,
    ModerateIn,
    ModerationReport,
    ModerationReports,
    MyReview,
    People,
    PostIn,
    PostOut,
    Posts,
    RatingIn,
    Replies,
    ReplyIn,
    ReplyOut,
    ReportCreated,
    ReportIn,
    ReviewIn,
    Reviews,
    RoleIn,
    Safety,
    SideIn,
    VoteIn,
    Watchlist,
)
from app.modules.email.service import Enqueue
from app.modules.profiles.models import Profile
from app.realtime import bus, gateway

router = APIRouter(prefix=API_PREFIX, tags=["community"])

NO_STORE = {"Cache-Control": "private, no-store"}
POLL_LIMIT = Limit("community:poll", 60, 60)

GroupId = Annotated[str, Path(min_length=1, max_length=24)]
PostId = Annotated[str, Path(min_length=1, max_length=24)]
PersonId = Annotated[str, Path(min_length=1, max_length=40)]
Moderators = Annotated[SignedIn, require_roles("moderator")]


async def optional_me(
    viewer: CurrentViewer, db: DbSession, scope: ViewerScope
) -> service.Me | None:
    """The caller, when signed in with a profile; None for guests."""
    if viewer.user is None or viewer.session is None or viewer.session.profile_id is None:
        return None
    profile = await db.get(Profile, viewer.session.profile_id)
    if profile is None or profile.user_id != viewer.user.id:
        return None
    return service.me_of(viewer.user, profile, scope)


async def require_me(watching: CurrentProfile, scope: ViewerScope) -> service.Me:
    return service.me_of(watching.user, watching.profile, scope)


MaybeMe = Annotated[service.Me | None, Depends(optional_me)]
Me = Annotated[service.Me, Depends(require_me)]


# ---- Groups -------------------------------------------------------------------------------


@router.get("/groups", response_model=Groups)
async def list_groups(
    me: MaybeMe,
    scope: ViewerScope,
    db: DbSession,
    settings: AppSettings,
    response: Response,
    kind: Annotated[Literal["mine", "discover"], Query(alias="scope")] = "discover",
) -> Groups:
    response.headers.update(NO_STORE)
    return Groups(items=await service.list_groups(db, settings, kind, me, scope))


@router.post("/groups", response_model=GroupOut, status_code=201)
async def create_group(
    body: GroupIn, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> GroupOut:
    return await service.create_group(db, redis, settings, me, body)


@router.get("/groups/{group_id}", response_model=GroupOut)
async def get_group(
    group_id: GroupId,
    me: MaybeMe,
    scope: ViewerScope,
    db: DbSession,
    settings: AppSettings,
    response: Response,
) -> GroupOut:
    g, _ = await service.find_group(db, group_id, me)
    response.headers.update(NO_STORE)
    return await service.group_out(db, settings, g, me, scope)


@router.post("/groups/{group_id}/join", response_model=GroupOut)
async def join(
    group_id: GroupId, body: JoinIn, me: Me, db: DbSession, settings: AppSettings
) -> GroupOut:
    return await service.join(db, settings, me, group_id, body.token)


@router.post("/groups/{group_id}/leave", status_code=204)
async def leave(group_id: GroupId, me: Me, db: DbSession) -> Response:
    await service.leave(db, me, group_id)
    return Response(status_code=204)


@router.post("/groups/{group_id}/invite", response_model=GroupOut)
async def new_invite(group_id: GroupId, me: Me, db: DbSession, settings: AppSettings) -> GroupOut:
    return await service.regenerate_invite(db, settings, me, group_id)


@router.get("/groups/{group_id}/members", response_model=Members)
async def members(
    group_id: GroupId, me: Me, db: DbSession, settings: AppSettings, response: Response
) -> Members:
    response.headers.update(NO_STORE)
    return Members(items=await service.members(db, settings, me, group_id))


@router.put("/groups/{group_id}/members/{person}/role", response_model=Members)
async def set_role(
    group_id: GroupId, person: PersonId, body: RoleIn, me: Me, db: DbSession, settings: AppSettings
) -> Members:
    return Members(items=await service.set_role(db, settings, me, group_id, person, body.role))


@router.delete("/groups/{group_id}/members/{person}", response_model=Members)
async def remove_member(
    group_id: GroupId, person: PersonId, me: Me, db: DbSession, settings: AppSettings
) -> Members:
    return Members(items=await service.remove_member(db, settings, me, group_id, person))


# ---- Posts --------------------------------------------------------------------------------


@router.get("/groups/{group_id}/posts", response_model=Posts)
async def posts(
    group_id: GroupId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
) -> Posts:
    response.headers.update(NO_STORE)
    last = await bus.latest_id(redis, service.channel(group_id))
    return Posts(items=await service.posts(db, settings, me, group_id), last_event_id=last)


@router.post("/groups/{group_id}/posts", response_model=PostOut, status_code=201)
async def create_post(
    group_id: GroupId,
    body: PostIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    request: Request,
) -> PostOut:
    enqueue: Enqueue = request.app.state.email_enqueue
    return await service.create_post(db, redis, settings, me, group_id, body, enqueue)


@router.delete("/groups/{group_id}/posts/{post_id}", status_code=204)
async def delete_post(
    group_id: GroupId, post_id: PostId, me: Me, db: DbSession, redis: RedisClient
) -> Response:
    await service.delete_post(db, redis, me, group_id, post_id)
    return Response(status_code=204)


@router.put("/groups/{group_id}/posts/{post_id}/vote", response_model=PostOut)
async def vote(
    group_id: GroupId,
    post_id: PostId,
    body: VoteIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PostOut:
    return await service.vote(db, redis, settings, me, group_id, post_id, body.option)


@router.put("/groups/{group_id}/posts/{post_id}/side", response_model=PostOut)
async def side(
    group_id: GroupId,
    post_id: PostId,
    body: SideIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PostOut:
    return await service.side(db, redis, settings, me, group_id, post_id, body.side)


@router.get("/groups/{group_id}/posts/{post_id}/replies", response_model=Replies)
async def replies(
    group_id: GroupId,
    post_id: PostId,
    me: Me,
    db: DbSession,
    settings: AppSettings,
    response: Response,
) -> Replies:
    response.headers.update(NO_STORE)
    return Replies(items=await service.replies(db, settings, me, group_id, post_id))


@router.post("/groups/{group_id}/posts/{post_id}/replies", response_model=ReplyOut, status_code=201)
async def reply(
    group_id: GroupId,
    post_id: PostId,
    body: ReplyIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> ReplyOut:
    return await service.reply(db, redis, settings, me, group_id, post_id, body)


class GroupEvent(BaseModel):
    id: str
    event: dict[str, object]


class GroupEvents(BaseModel):
    events: list[GroupEvent]
    last_event_id: str
    gap: bool


@router.get("/groups/{group_id}/events", response_model=GroupEvents)
async def events(
    group_id: GroupId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
    since: Annotated[str | None, Query(max_length=44)] = None,
) -> GroupEvents:
    await enforce(redis, POLL_LIMIT, str(me.user.id))
    g, role = await service.find_group(db, group_id, me)
    service.require_member(role)
    hidden = await service.hidden_people(db, settings, me)
    backfill = await bus.since(redis, service.channel(g.id), since, gateway.BACKFILL_LIMIT)
    response.headers.update(NO_STORE)
    return GroupEvents(
        events=[
            GroupEvent(id=event_id, event=shown)
            for event_id, event in backfill.events
            if (shown := service.event_for(event, hidden)) is not None
        ],
        last_event_id=backfill.last_id,
        gap=backfill.gap,
    )


# ---- Shared watchlist ---------------------------------------------------------------------


@router.get("/groups/{group_id}/watchlist", response_model=Watchlist)
async def watchlist(group_id: GroupId, me: Me, db: DbSession, response: Response) -> Watchlist:
    response.headers.update(NO_STORE)
    return Watchlist(items=await service.watchlist(db, me, group_id))


@router.put("/groups/{group_id}/watchlist/{title}", response_model=Watchlist)
async def add_to_watchlist(group_id: GroupId, title: TitleKey, me: Me, db: DbSession) -> Watchlist:
    return Watchlist(items=await service.set_watchlist(db, me, group_id, title, True))


@router.delete("/groups/{group_id}/watchlist/{title}", response_model=Watchlist)
async def remove_from_watchlist(
    group_id: GroupId, title: TitleKey, me: Me, db: DbSession
) -> Watchlist:
    return Watchlist(items=await service.set_watchlist(db, me, group_id, title, False))


# ---- People -------------------------------------------------------------------------------


@router.get("/people", response_model=People)
async def people(me: Me, db: DbSession, settings: AppSettings, response: Response) -> People:
    response.headers.update(NO_STORE)
    return People(items=await service.people(db, settings, me))


@router.put("/people/{person}/follow", response_model=FollowedPerson)
async def follow(
    person: PersonId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> FollowedPerson:
    return await service.follow(db, redis, settings, me, person, True)


@router.delete("/people/{person}/follow", response_model=FollowedPerson)
async def unfollow(
    person: PersonId, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> FollowedPerson:
    return await service.follow(db, redis, settings, me, person, False)


@router.get("/me/safety", response_model=Safety)
async def safety(me: Me, db: DbSession, settings: AppSettings, response: Response) -> Safety:
    response.headers.update(NO_STORE)
    return await service.safety(db, settings, me)


@router.put("/people/{person}/{kind}", response_model=Safety)
async def add_safety(
    person: PersonId,
    kind: Literal["block", "mute"],
    me: Me,
    db: DbSession,
    settings: AppSettings,
) -> Safety:
    return await service.set_safety(db, settings, me, person, kind, True)


@router.delete("/people/{person}/{kind}", response_model=Safety)
async def remove_safety(
    person: PersonId,
    kind: Literal["block", "mute"],
    me: Me,
    db: DbSession,
    settings: AppSettings,
) -> Safety:
    return await service.set_safety(db, settings, me, person, kind, False)


# ---- Ratings and reviews ------------------------------------------------------------------


@router.get("/titles/{title}/reviews", response_model=Reviews)
async def reviews(
    title: TitleKey,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    response: Response,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> Reviews:
    response.headers.update(NO_STORE)
    return await service.reviews(db, title, scope, viewer.user.id if viewer.user else None, cursor)


@router.get("/titles/{title}/my-review", response_model=MyReview)
async def my_review(
    title: TitleKey, watching: CurrentProfile, scope: ViewerScope, db: DbSession, response: Response
) -> MyReview:
    response.headers.update(NO_STORE)
    return await service.my_review(db, watching.profile, title, scope)


@router.put("/titles/{title}/rating", response_model=MyReview)
async def rate(
    title: TitleKey, body: RatingIn, watching: CurrentProfile, scope: ViewerScope, db: DbSession
) -> MyReview:
    # Ratings are private to the profile, so kids profiles may rate too (D-139).
    return await service.rate(db, watching.user, watching.profile, title, scope, body.rating)


@router.put("/titles/{title}/review", response_model=MyReview)
async def save_review(
    title: TitleKey,
    body: ReviewIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> MyReview:
    return await service.save_review(db, redis, settings, me, title, body)


@router.delete("/titles/{title}/review", response_model=MyReview)
async def delete_review(title: TitleKey, me: Me, db: DbSession) -> MyReview:
    return await service.delete_review(db, me, title)


# ---- Reports ------------------------------------------------------------------------------


@router.post("/reports", response_model=ReportCreated, status_code=201)
async def report(
    body: ReportIn, me: Me, db: DbSession, redis: RedisClient, settings: AppSettings
) -> ReportCreated:
    return ReportCreated(id=await service.report(db, redis, settings, me, body))


@router.get("/studio/moderation", response_model=ModerationReports)
async def queue(account: Moderators, db: DbSession, response: Response) -> ModerationReports:
    response.headers.update(NO_STORE)
    return ModerationReports(items=await service.queue(db))


@router.post("/studio/moderation/{report_id}", response_model=ModerationReport)
async def moderate(
    report_id: Annotated[str, Path(pattern=r"^rep_[A-Za-z0-9_-]{1,20}$")],
    body: ModerateIn,
    account: Moderators,
    db: DbSession,
    redis: RedisClient,
) -> ModerationReport:
    return await service.moderate(db, redis, account.user.id, report_id, body.action)

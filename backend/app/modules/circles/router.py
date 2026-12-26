"""Movie Circles (spec 8.8, D-077).

- GET    /circles/{title}                      the spoiler-safe window up to `to` seconds
- GET    /circles/{title}/events?since=&at=    realtime events since an id, for players that
                                               cannot keep a WebSocket open (polling)
- POST   /circles/{title}/comments             post a comment at a moment in the film
- POST   /circles/{title}/reactions            batched reactions at a moment
- PUT    /circles/comments/{id}/like           like; DELETE to take the like back
- DELETE /circles/comments/{id}                delete your own comment
- POST   /circles/comments/{id}/report         report a comment (once per person)
- POST   /circles/comments/{id}/block-author   block whoever wrote it, anonymous or not
- GET    /me/blocks                            people you blocked; DELETE /me/blocks/{id}
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import CurrentViewer
from app.modules.catalogue.router import TitleKey, ViewerScope
from app.modules.circles import live, service
from app.modules.circles.schemas import (
    BlockList,
    BlockOut,
    CircleCommentOut,
    CircleWindowOut,
    CommentIn,
    EventOut,
    EventsOut,
    LikeOut,
    ReactionsIn,
    ReportIn,
    Thread,
)
from app.realtime import bus, gateway

router = APIRouter(prefix=API_PREFIX, tags=["circles"])

CommentId = Annotated[str, Path(min_length=4, max_length=32, pattern=r"^cc_[A-Za-z0-9_-]+$")]
WINDOW_LIMIT = Limit("circle_window", 120, 60)
POLL_LIMIT = Limit("circle_poll", 30, 60)
NO_STORE = {"Cache-Control": "private, no-store"}


@router.get("/circles/{title}", response_model=CircleWindowOut)
async def circle_window(
    title: TitleKey,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
    to: Annotated[float, Query(ge=0, le=86_400)],
    start: Annotated[float | None, Query(alias="from", ge=0, le=86_400)] = None,
    thread: Thread = "scene",
    episode_id: Annotated[str | None, Query(max_length=96)] = None,
    show_all: Annotated[bool, Query(alias="all")] = False,
    # The viewer says they have finished ("I've finished"): spoiler safety protects them from
    # what is ahead, so their word opens it, as reaching 90% on any device does.
    finished: bool = False,
) -> CircleWindowOut:
    reader = await service.reader_of(db, viewer)
    subject = str(reader.user_id) if reader.user_id else f"{scope.territory}:guest"
    await enforce(redis, WINDOW_LIMIT, subject)
    response.headers.update(NO_STORE)
    return await service.window(
        db,
        redis,
        settings,
        reader,
        scope,
        title,
        to=to,
        start=start,
        thread=thread,
        episode_id=episode_id,
        show_all=show_all,
        said_finished=finished,
    )


@router.get("/circles/{title}/events", response_model=EventsOut)
async def circle_events(
    title: TitleKey,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
    at: Annotated[float, Query(ge=0, le=86_400)],
    since: Annotated[str | None, Query(max_length=44)] = None,
) -> EventsOut:
    reader = await service.reader_of(db, viewer)
    subject = str(reader.user_id) if reader.user_id else f"{scope.territory}:guest:{title}"
    await enforce(redis, POLL_LIMIT, subject)
    found = await service.open_title(db, reader, scope, title)
    blocked = {service.author_id(settings, b) for b in await service.blocked_by(db, reader.user_id)}
    backfill = await bus.since(redis, service.channel(found.id), since, gateway.BACKFILL_LIMIT)
    events = [
        EventOut(id=event_id, event=shown)
        for event_id, event in backfill.events
        if (shown := gateway.for_viewer(event, at, blocked)) is not None
    ]
    response.headers.update(NO_STORE)
    return EventsOut(
        events=events,
        last_event_id=backfill.last_id,
        gap=backfill.gap,
        viewers=await live.watching(redis, found.id, settings.playback_stale_seconds),
    )


@router.post("/circles/{title}/comments", response_model=CircleCommentOut, status_code=201)
async def post_comment(
    title: TitleKey,
    body: CommentIn,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> CircleCommentOut:
    reader = await service.reader_of(db, viewer)
    return await service.post(db, redis, settings, reader, scope, title, body)


@router.post("/circles/{title}/reactions", status_code=204)
async def post_reactions(
    title: TitleKey,
    body: ReactionsIn,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    reader = await service.reader_of(db, viewer)
    await service.react(db, redis, settings, reader, scope, title, body)
    return Response(status_code=204)


@router.put("/circles/comments/{comment_id}/like", response_model=LikeOut)
async def like(
    comment_id: CommentId,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    settings: AppSettings,
) -> LikeOut:
    reader = await service.reader_of(db, viewer)
    return await service.like(db, settings, reader, scope, comment_id, True)


@router.delete("/circles/comments/{comment_id}/like", response_model=LikeOut)
async def unlike(
    comment_id: CommentId,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    settings: AppSettings,
) -> LikeOut:
    reader = await service.reader_of(db, viewer)
    return await service.like(db, settings, reader, scope, comment_id, False)


@router.delete("/circles/comments/{comment_id}", status_code=204)
async def delete_comment(
    comment_id: CommentId,
    viewer: CurrentViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    reader = await service.reader_of(db, viewer)
    await service.remove_own(db, redis, settings, reader, comment_id)
    return Response(status_code=204)


@router.post("/circles/comments/{comment_id}/report", status_code=204)
async def report_comment(
    comment_id: CommentId,
    body: ReportIn,
    viewer: CurrentViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    reader = await service.reader_of(db, viewer)
    await service.report(db, redis, settings, reader, comment_id, body)
    return Response(status_code=204)


@router.post("/circles/comments/{comment_id}/block-author", response_model=BlockOut)
async def block_author(
    comment_id: CommentId,
    viewer: CurrentViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> BlockOut:
    reader = await service.reader_of(db, viewer)
    return await service.block_author(db, redis, settings, reader, comment_id)


@router.get("/me/blocks", response_model=BlockList)
async def my_blocks(viewer: CurrentViewer, db: DbSession, settings: AppSettings) -> BlockList:
    reader = await service.reader_of(db, viewer)
    return await service.blocks(db, settings, reader)


@router.delete("/me/blocks/{block_id}", status_code=204)
async def unblock(
    block_id: Annotated[str, Path(min_length=4, max_length=40)],
    viewer: CurrentViewer,
    db: DbSession,
    settings: AppSettings,
) -> Response:
    reader = await service.reader_of(db, viewer)
    await service.unblock(db, settings, reader, block_id)
    return Response(status_code=204)

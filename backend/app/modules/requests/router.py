"""Film requests (D-092).

- POST/GET /api/v1/requests, DELETE /api/v1/requests/{id}: an account's own requests.
- GET /api/v1/studio/requests: the demand dashboard (editors, moderators; admins).
- POST /api/v1/studio/requests/{link,decline,reopen}: editors act on one film's group.
"""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Response

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.modules.auth.deps import Account, SignedIn, require_roles
from app.modules.catalogue.router import ViewerScope
from app.modules.requests import service
from app.modules.requests.schemas import (
    DemandDashboard,
    DemandDeclineIn,
    DemandKeyIn,
    DemandLinkIn,
    FilmRequestIn,
    FilmRequestOut,
    FilmRequests,
)

router = APIRouter(prefix=API_PREFIX, tags=["requests"])

Readers = Annotated[SignedIn, require_roles("editor", "moderator")]
Editors = Annotated[SignedIn, require_roles("editor")]


@router.post("/requests", response_model=FilmRequestOut, status_code=201)
async def request_film(
    body: FilmRequestIn,
    account: Account,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
) -> FilmRequestOut:
    out, new = await service.create(db, redis, settings, account.user.id, scope, body)
    if not new:
        response.status_code = 200
        return out.model_copy(update={"already_requested": True})
    return out


@router.get("/requests", response_model=FilmRequests)
async def my_requests(
    account: Account,
    db: DbSession,
    response: Response,
    title_id: Annotated[str | None, Query(max_length=64)] = None,
) -> FilmRequests:
    response.headers["Cache-Control"] = "private, no-store"
    return FilmRequests(items=await service.mine(db, account.user.id, title_id))


@router.delete("/requests/{request_id}", status_code=204)
async def withdraw(request_id: uuid.UUID, account: Account, db: DbSession) -> Response:
    await service.withdraw(db, account.user.id, request_id)
    return Response(status_code=204)


@router.get("/studio/requests", response_model=DemandDashboard)
async def demand(
    account: Readers,
    db: DbSession,
    response: Response,
    days: Annotated[Literal["7", "28", "90", "all"], Query()] = "28",
    status: Annotated[Literal["open", "linked", "declined"] | None, Query()] = None,
    q: Annotated[str, Query(max_length=80)] = "",
) -> DemandDashboard:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.dashboard(db, None if days == "all" else int(days), status, q)


@router.post("/studio/requests/link")
async def link(body: DemandLinkIn, account: Editors, db: DbSession) -> dict[str, int]:
    return {"requests": await service.link(db, account.user.id, body.key, body.title_id)}


@router.post("/studio/requests/decline")
async def decline(body: DemandDeclineIn, account: Editors, db: DbSession) -> dict[str, int]:
    if len(" ".join(body.reason.split())) < 2:
        raise AppError("VALIDATION_ERROR", "Say why, in a few words.", 422)
    return {"requests": await service.decline(db, account.user.id, body.key, body.reason)}


@router.post("/studio/requests/reopen")
async def reopen(body: DemandKeyIn, account: Editors, db: DbSession) -> dict[str, int]:
    return {"requests": await service.reopen(db, account.user.id, body.key)}

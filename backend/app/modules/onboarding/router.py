"""Producer onboarding (P1, D-101 to D-103).

- GET  /api/v1/producer-agreement: the current licence text (public: read it before applying).
- GET  /api/v1/producer-applications/me, POST /api/v1/producer-applications,
  POST /api/v1/producer-applications/{id}/withdraw: the applicant's own application.
- GET  /api/v1/studio/applications, POST .../{id}/approve, POST .../{id}/decline: editors.
- GET, POST /api/v1/studio/titles/{id}/agreement: a title's licence acceptance (the creator
  who submitted it accepts; staff read it).
- PUT /api/v1/studio/titles/{id}/agreement/terms: the revenue share offered (editors, D-105).
"""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request, Response

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.modules.auth.deps import Account, SignedIn, require_roles
from app.modules.catalogue.studio import Makers, TitleId, Viewers, _title, actor_of
from app.modules.email.service import Enqueue
from app.modules.onboarding import service
from app.modules.onboarding.schemas import (
    AcceptanceIn,
    AgreementOut,
    ApplicationIn,
    ApplicationOut,
    ApplicationQueue,
    DeclineIn,
    MyApplication,
    RevenueTermsIn,
    TitleAgreement,
)

router = APIRouter(prefix=API_PREFIX, tags=["onboarding"])

Editors = Annotated[SignedIn, require_roles("editor")]


def _enqueue(request: Request) -> Enqueue:
    enqueue: Enqueue = request.app.state.email_enqueue
    return enqueue


@router.get("/producer-agreement", response_model=AgreementOut)
async def agreement(settings: AppSettings, response: Response) -> AgreementOut:
    response.headers["Cache-Control"] = "public, max-age=300"
    return service.agreement_out(settings)


@router.get("/producer-applications/me", response_model=MyApplication)
async def my_application(account: Account, db: DbSession, response: Response) -> MyApplication:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.mine(db, account.user.id)


@router.post("/producer-applications", response_model=ApplicationOut, status_code=201)
async def apply(
    body: ApplicationIn, account: Account, db: DbSession, redis: RedisClient
) -> ApplicationOut:
    return await service.apply(db, redis, account.user, body)


@router.post("/producer-applications/{application_id}/withdraw", status_code=204)
async def withdraw(application_id: uuid.UUID, account: Account, db: DbSession) -> Response:
    await service.withdraw(db, account.user.id, application_id)
    return Response(status_code=204)


@router.get("/studio/applications", response_model=ApplicationQueue)
async def applications(
    account: Editors,
    db: DbSession,
    response: Response,
    status: Annotated[Literal["pending", "approved", "declined"], Query()] = "pending",
) -> ApplicationQueue:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.queue(db, status)


@router.post("/studio/applications/{application_id}/approve", response_model=ApplicationOut)
async def approve(
    application_id: uuid.UUID,
    account: Editors,
    db: DbSession,
    settings: AppSettings,
    request: Request,
) -> ApplicationOut:
    return await service.approve(db, settings, _enqueue(request), account.user.id, application_id)


@router.post("/studio/applications/{application_id}/decline", response_model=ApplicationOut)
async def decline(
    application_id: uuid.UUID,
    body: DeclineIn,
    account: Editors,
    db: DbSession,
    settings: AppSettings,
    request: Request,
) -> ApplicationOut:
    return await service.decline(
        db, settings, _enqueue(request), account.user.id, application_id, body.reason
    )


@router.get("/studio/titles/{title_id}/agreement", response_model=TitleAgreement)
async def title_agreement(
    title_id: TitleId, account: Viewers, db: DbSession, settings: AppSettings, response: Response
) -> TitleAgreement:
    response.headers["Cache-Control"] = "private, no-store"
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    return await service.title_agreement(db, settings, title, editor=actor.editor)


@router.put("/studio/titles/{title_id}/agreement/terms", response_model=TitleAgreement)
async def set_terms(
    title_id: TitleId,
    body: RevenueTermsIn,
    account: Editors,
    db: DbSession,
    settings: AppSettings,
) -> TitleAgreement:
    title = await _title(db, await actor_of(db, account), title_id)
    return await service.set_terms(db, settings, account.user.id, title, body)


@router.post("/studio/titles/{title_id}/agreement", response_model=TitleAgreement)
async def accept(
    title_id: TitleId,
    body: AcceptanceIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    request: Request,
) -> TitleAgreement:
    title = await _title(db, await actor_of(db, account), title_id)
    return await service.accept(
        db,
        redis,
        settings,
        account.user.id,
        title,
        body,
        client_ip(request),
        request.headers.get("user-agent", ""),
    )

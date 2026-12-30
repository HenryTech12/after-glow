"""Producer trust (P4, D-122 to D-127).

Viewers: report a pirated copy. Producers (creators): watermark their titles outside premieres,
request takedowns and follow their titles' cases. Staff (editors, moderators, admins): the
takedown queue, notice drafts and the YouTube suspects. Admins: leak trace and account actions.
"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request, Response

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.admin.models import STAFF_ROLES
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.auth.deps import Account, SignedIn, require_roles
from app.modules.billing.router import EnqueueDep
from app.modules.catalogue.models import Title
from app.modules.protection import appeals, monitor, takedowns, trace
from app.modules.protection.models import TitleProtection
from app.modules.protection.schemas import (
    AccountActionIn,
    AccountLiftIn,
    AppealDecisionIn,
    AppealIn,
    AppealOut,
    AppealPage,
    AppealView,
    MonitorHitOut,
    MonitorPage,
    MonitorStatusOut,
    NoticeOut,
    PiracyReportIn,
    PiracyReportOut,
    TakedownCaseOut,
    TakedownDetailOut,
    TakedownNoteIn,
    TakedownPage,
    TakedownRequestIn,
    TakedownStatusIn,
    TitleProtectionIn,
    TitleProtectionOut,
    TraceAccount,
    TraceIn,
    TraceOut,
)
from app.modules.users.models import User

router = APIRouter(prefix=API_PREFIX, tags=["protection"])

Admins = Annotated[SignedIn, require_roles("admin")]
Staff = Annotated[SignedIn, require_roles("editor", "moderator")]
Studio = Annotated[SignedIn, require_roles("creator", "editor", "moderator")]
Editors = Annotated[SignedIn, require_roles("creator", "editor")]

REPORTS = Limit("piracy_report", 10, 24 * 3600)
REQUESTS = Limit("takedown_request", 50, 24 * 3600)
TRACES = Limit("watermark_trace", 60, 3600)
APPEAL_IP = Limit("appeal_ip", 30, 3600)

MonitorEnqueue = Callable[[], None]


def celery_monitor_enqueue() -> None:
    from app.workers.tasks.protection import youtube_monitor

    youtube_monitor.apply_async(queue="default")


async def _is_staff(db: DbSession, user: User) -> bool:
    return bool(set(await sessions.roles_of(db, user.id)) & STAFF_ROLES)


# Viewers ----------------------------------------------------------------------------------


@router.post("/piracy-reports", response_model=PiracyReportOut, status_code=202)
async def report_copy(
    body: PiracyReportIn, account: Account, db: DbSession, redis: RedisClient
) -> PiracyReportOut:
    """ "Report a pirated copy": a link to it and where it is. Accounts only (D-124)."""
    await enforce(
        redis,
        REPORTS,
        str(account.user.id),
        "That's a lot of reports today. Thank you: try again tomorrow.",
    )
    platform = await takedowns.report(
        db, account.user, body.title_id, body.url, body.platform, body.note
    )
    return PiracyReportOut(platform=platform)


# Leak trace (admins) ----------------------------------------------------------------------


@router.post("/studio/protection/trace", response_model=TraceOut)
async def trace_code(body: TraceIn, account: Admins, db: DbSession, redis: RedisClient) -> TraceOut:
    await enforce(redis, TRACES, str(account.user.id))
    return await trace.trace(db, account.user.id, body.code)


async def _user(db: DbSession, user_id: str) -> User:
    try:
        key = uuid.UUID(user_id)
    except ValueError:
        key = None
    user = await db.get(User, key) if key else None
    if user is None:
        raise AppError("USER_NOT_FOUND", "No such account.", 404)
    return user


@router.get("/studio/protection/accounts/{user_id}", response_model=TraceAccount)
async def account_state(user_id: str, account: Admins, db: DbSession) -> TraceAccount:
    return await trace.account_out(db, await _user(db, user_id))


@router.post("/studio/protection/accounts/{user_id}/restrict", response_model=TraceAccount)
async def restrict_account(
    user_id: str,
    body: AccountActionIn,
    account: Admins,
    db: DbSession,
    settings: AppSettings,
    enqueue: EnqueueDep,
) -> TraceAccount:
    if not body.block_premieres and not body.suspend:
        raise AppError("NOTHING_TO_DO", "Choose at least one action.", 422)
    return await trace.restrict(db, settings, enqueue, account.user.id, user_id, body)


@router.post("/studio/protection/accounts/{user_id}/lift", response_model=TraceAccount)
async def lift_restrictions(
    user_id: str, body: AccountLiftIn, account: Admins, db: DbSession
) -> TraceAccount:
    return await trace.lift(db, account.user.id, user_id, body)


# Appeals (D-128): the holder, by the emailed link; admins decide -------------------------


@router.get("/appeals/{token}", response_model=AppealView)
async def appeal_view(
    token: str, request: Request, db: DbSession, redis: RedisClient
) -> AppealView:
    await enforce(redis, APPEAL_IP, client_ip(request))
    return await appeals.view(db, token)


@router.post("/appeals/{token}", response_model=AppealView)
async def appeal_send(
    token: str, body: AppealIn, request: Request, db: DbSession, redis: RedisClient
) -> AppealView:
    await enforce(redis, APPEAL_IP, client_ip(request))
    return await appeals.submit(db, token, body.message)


@router.get("/studio/protection/appeals", response_model=AppealPage)
async def appeal_queue(
    account: Admins,
    db: DbSession,
    status: Literal["open", "decided"] = "open",
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AppealPage:
    return await appeals.queue(db, status, cursor, limit)


@router.post("/studio/protection/appeals/{appeal_id}/decide", response_model=AppealOut)
async def appeal_decide(
    appeal_id: str,
    body: AppealDecisionIn,
    account: Admins,
    db: DbSession,
    settings: AppSettings,
    enqueue: EnqueueDep,
) -> AppealOut:
    return await appeals.decide(db, settings, enqueue, account.user.id, appeal_id, body)


# Title protection (producers and editors) -------------------------------------------------


async def _owned_title(db: DbSession, user: User, title_id: str) -> Title:
    title = await db.get(Title, title_id)
    if title is None or (not await _is_staff(db, user) and title.submitted_by != user.id):
        raise AppError("TITLE_NOT_FOUND", "No such title.", 404)
    return title


@router.get("/studio/titles/{title_id}/protection", response_model=TitleProtectionOut)
async def title_protection(title_id: str, account: Editors, db: DbSession) -> TitleProtectionOut:
    await _owned_title(db, account.user, title_id)
    row = await db.get(TitleProtection, title_id)
    return TitleProtectionOut(
        title_id=title_id,
        watermark_always=bool(row and row.watermark_always),
        updated_at=row.updated_at if row else None,
    )


@router.put("/studio/titles/{title_id}/protection", response_model=TitleProtectionOut)
async def set_title_protection(
    title_id: str, body: TitleProtectionIn, account: Editors, db: DbSession
) -> TitleProtectionOut:
    await _owned_title(db, account.user, title_id)
    at = datetime.now(UTC)
    row = await db.get(TitleProtection, title_id)
    if row is None:
        row = TitleProtection(title_id=title_id)
        db.add(row)
    row.watermark_always, row.updated_by, row.updated_at = (
        body.watermark_always,
        account.user.id,
        at,
    )
    await record(
        db,
        actor=account.user.id,
        action="protection.title_watermark",
        target_type="title",
        target_id=title_id,
        details={"watermark_always": body.watermark_always},
    )
    await db.commit()
    return TitleProtectionOut(
        title_id=title_id, watermark_always=row.watermark_always, updated_at=at
    )


# Takedowns --------------------------------------------------------------------------------


@router.get("/studio/takedowns", response_model=TakedownPage)
async def takedown_queue(
    account: Studio,
    db: DbSession,
    status: Annotated[
        Literal["new", "reviewing", "notice_sent", "removed", "rejected", "dismissed"] | None,
        Query(),
    ] = None,
    platform: Annotated[
        Literal["youtube", "telegram", "facebook", "tiktok", "website"] | None, Query()
    ] = None,
    title_id: Annotated[str | None, Query(max_length=64)] = None,
    open_only: bool = True,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> TakedownPage:
    return await takedowns.page(
        db,
        account.user,
        await _is_staff(db, account.user),
        status=status,
        platform=platform,
        title_id=title_id,
        open_only=open_only,
        cursor=cursor,
        limit=limit,
    )


@router.post("/studio/takedowns", response_model=TakedownCaseOut, status_code=201)
async def request_takedown(
    body: TakedownRequestIn, account: Studio, db: DbSession, redis: RedisClient
) -> TakedownCaseOut:
    await enforce(redis, REQUESTS, str(account.user.id))
    return await takedowns.request(
        db,
        account.user,
        await _is_staff(db, account.user),
        body.title_id,
        body.url,
        body.platform,
        body.note,
    )


@router.get("/studio/takedowns/{case_id}", response_model=TakedownDetailOut)
async def takedown_case(case_id: str, account: Studio, db: DbSession) -> TakedownDetailOut:
    return await takedowns.detail(db, account.user, await _is_staff(db, account.user), case_id)


@router.post("/studio/takedowns/{case_id}/status", response_model=TakedownDetailOut)
async def takedown_status(
    case_id: str, body: TakedownStatusIn, account: Staff, db: DbSession
) -> TakedownDetailOut:
    return await takedowns.set_status(db, account.user, case_id, body.status, body.note)


@router.post("/studio/takedowns/{case_id}/notes", response_model=TakedownDetailOut)
async def takedown_note(
    case_id: str, body: TakedownNoteIn, account: Studio, db: DbSession
) -> TakedownDetailOut:
    return await takedowns.add_note(
        db, account.user, await _is_staff(db, account.user), case_id, body.note
    )


@router.get("/studio/takedowns/{case_id}/notice", response_model=NoticeOut)
async def takedown_notice(
    case_id: str, account: Staff, db: DbSession, settings: AppSettings
) -> NoticeOut:
    return await takedowns.notice(db, settings, account.user, case_id)


@router.post("/studio/takedowns/{case_id}/notice-copied", status_code=204)
async def takedown_notice_copied(case_id: str, account: Staff, db: DbSession) -> Response:
    await takedowns.mark_notice_copied(db, account.user, case_id)
    return Response(status_code=204)


# YouTube monitoring (staff) ---------------------------------------------------------------


@router.get("/studio/monitor", response_model=MonitorStatusOut)
async def monitor_status(
    account: Staff, db: DbSession, redis: RedisClient, settings: AppSettings
) -> MonitorStatusOut:
    return await monitor.status(db, redis, settings, datetime.now(UTC))


@router.get("/studio/monitor/hits", response_model=MonitorPage)
async def monitor_hits(
    account: Staff,
    db: DbSession,
    status: Literal["new", "dismissed", "case_opened"] = "new",
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> MonitorPage:
    return await monitor.hits(db, status, cursor, limit)


@router.post("/studio/monitor/hits/{hit_id}/dismiss", response_model=MonitorHitOut)
async def dismiss_hit(hit_id: str, account: Staff, db: DbSession) -> MonitorHitOut:
    return await monitor.review(db, account.user.id, hit_id, "dismiss")


@router.post("/studio/monitor/hits/{hit_id}/open-case", response_model=MonitorHitOut)
async def hit_to_case(hit_id: str, account: Staff, db: DbSession) -> MonitorHitOut:
    return await monitor.review(db, account.user.id, hit_id, "open_case")


@router.post("/studio/monitor/run", status_code=202)
async def run_monitor(
    request: Request, account: Admins, db: DbSession, settings: AppSettings
) -> dict[str, bool]:
    """Searches now, within the same daily budget as the scheduled run."""
    if not settings.youtube_api_key:
        raise AppError("MONITOR_OFF", "Set YOUTUBE_API_KEY to turn on the YouTube search.", 409)
    enqueue: MonitorEnqueue = request.app.state.monitor_enqueue
    enqueue()
    await record(
        db,
        actor=account.user.id,
        action="monitor.run",
        target_type="monitor",
        target_id=None,
    )
    await db.commit()
    return {"queued": True}

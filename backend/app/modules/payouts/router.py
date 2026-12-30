"""Producer payouts API (P3, D-114 to D-121).

Producers (creator role): their payout account, balance and statements.
Admins: payout runs (prepare, review, approve, discard), ad revenue, suspicious watch time,
the payout blocklist and the accountant export.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import func, select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.auth.deps import SignedIn, require_roles
from app.modules.billing import prices
from app.modules.billing.router import EnqueueDep, PaymentsDep
from app.modules.payouts import accounts, fraud, runs, statements
from app.modules.payouts.models import (
    AdRevenue,
    LedgerEntry,
    PayoutAccount,
    PayoutBlock,
    PayoutEarning,
    PayoutLine,
    PayoutRun,
    PayoutTransfer,
)
from app.modules.payouts.schemas import (
    AccountConfirmIn,
    AccountResolveIn,
    AccountResolveOut,
    AdRevenueIn,
    AdRevenueOut,
    FlagClearIn,
    PayoutAccountOut,
    PayoutApproveIn,
    PayoutBankOut,
    PayoutBlockIn,
    PayoutBlockOut,
    PayoutEarningOut,
    PayoutLineOut,
    PayoutPrepareIn,
    PayoutRunDetail,
    PayoutRunOut,
    PayoutsMe,
    PayoutStatementRow,
    PayoutTransferOut,
    WatchFlagIn,
    WatchFlagOut,
)
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/studio/payouts", tags=["payouts"])

Producers = Annotated[SignedIn, require_roles("creator")]
Admins = Annotated[SignedIn, require_roles("admin")]

RESOLVE_LIMIT = Limit("payouts-resolve", 10, 600)
CONFIRM_LIMIT = Limit("payouts-confirm", 5, 3600)


def queue_of(request: Request) -> runs.TransferQueue:
    value: runs.TransferQueue = request.app.state.payout_queue
    return value


QueueDep = Annotated[runs.TransferQueue, Depends(queue_of)]


def _account(row: PayoutAccount | None) -> PayoutAccountOut | None:
    if row is None:
        return None
    return PayoutAccountOut(
        id=str(row.id),
        bank_name=row.bank_name,
        last4=row.last4,
        account_name=row.account_name,
        status=row.status,
        hold_until=row.hold_until,
        created_at=row.created_at,
    )


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


# --- Producers ------------------------------------------------------------------------------


@router.get("/me", response_model=PayoutsMe)
async def me(
    producer: Producers, db: DbSession, settings: AppSettings, response: Response
) -> PayoutsMe:
    _no_store(response)
    uid = producer.user.id
    active, pending = await accounts.current(db, uid)
    held = await db.execute(
        select(
            func.coalesce(func.sum(-LedgerEntry.amount_kobo), 0), func.min(LedgerEntry.release_at)
        ).where(
            LedgerEntry.producer_id == uid,
            LedgerEntry.kind == "reserve_held",
            LedgerEntry.released_at.is_(None),
        )
    )
    reserve, next_release = held.one()
    rows = await db.execute(
        select(PayoutLine, PayoutRun)
        .join(PayoutRun, PayoutRun.id == PayoutLine.run_id)
        .where(PayoutLine.producer_id == uid, PayoutRun.status == "approved")
        .order_by(PayoutRun.month.desc())
        .limit(36)
    )
    out = []
    for line, run in rows:
        transfer = await db.scalar(
            select(PayoutTransfer)
            .where(PayoutTransfer.line_id == line.id)
            .order_by(PayoutTransfer.attempt.desc())
            .limit(1)
        )
        out.append(
            PayoutStatementRow(
                line_id=str(line.id),
                month=run.month,
                run_status=run.status,
                earnings_kobo=line.earnings_kobo,
                payable_kobo=line.payable_kobo,
                status=line.status,
                transfer_reference=transfer.reference if transfer else None,
                transfer_status=transfer.status if transfer else None,
            )
        )
    return PayoutsMe(
        account=_account(active),
        pending=_account(pending),
        balance_kobo=await runs.balance(db, uid),
        reserve_held_kobo=int(reserve or 0),
        next_reserve_release=next_release,
        minimum_kobo=settings.payout_minimum_ngn * 100,
        withholding_pct=settings.payout_withholding_pct,
        reserve_pct=settings.payout_reserve_pct,
        reserve_days=settings.payout_reserve_days,
        hold_hours=settings.payout_account_hold_hours,
        statements=out,
    )


@router.get("/banks", response_model=list[PayoutBankOut])
async def banks(
    _producer: Producers, redis: RedisClient, payments: PaymentsDep
) -> list[PayoutBankOut]:
    return [PayoutBankOut(name=b.name, code=b.code) for b in await accounts.banks(redis, payments)]


@router.post("/account/resolve", response_model=AccountResolveOut)
async def resolve(
    body: AccountResolveIn, producer: Producers, redis: RedisClient, payments: PaymentsDep
) -> AccountResolveOut:
    await enforce(redis, RESOLVE_LIMIT, str(producer.user.id))
    r = await accounts.resolve(redis, payments, producer.user, body.bank_code, body.account_number)
    return AccountResolveOut(
        token=r.token, bank_name=r.bank_name, last4=r.last4, account_name=r.account_name
    )


@router.post("/account/confirm", response_model=PayoutAccountOut, status_code=201)
async def confirm(
    body: AccountConfirmIn,
    producer: Producers,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    payments: PaymentsDep,
    enqueue: EnqueueDep,
) -> PayoutAccountOut:
    await enforce(redis, CONFIRM_LIMIT, str(producer.user.id))
    row = await accounts.confirm(
        db, redis, settings, payments, enqueue, producer.user, body.token, body.password
    )
    out = _account(row)
    assert out is not None
    return out


@router.delete("/account/pending", status_code=204)
async def cancel_change(producer: Producers, db: DbSession) -> Response:
    await accounts.cancel_change(db, producer.user)
    return Response(status_code=204)


async def _statement(db: DbSession, viewer: SignedIn, line_id: uuid.UUID) -> statements.Statement:
    s = await statements.load(db, line_id)
    roles = set(await sessions.roles_of(db, viewer.user.id))
    if s.line.producer_id != viewer.user.id and "admin" not in roles:
        raise AppError("PAYOUT_STATEMENT_NOT_FOUND", "No such statement.", 404)
    if s.run.status != "approved" and "admin" not in roles:
        raise AppError("PAYOUT_STATEMENT_NOT_FOUND", "No such statement.", 404)
    return s


@router.get("/statements/{line_id}.csv")
async def statement_csv(line_id: uuid.UUID, viewer: Producers, db: DbSession) -> Response:
    s = await _statement(db, viewer, line_id)
    return Response(
        statements.as_csv(s),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{statements.filename(s, "csv")}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/statements/{line_id}.pdf")
async def statement_pdf(
    line_id: uuid.UUID, viewer: Producers, db: DbSession, settings: AppSettings
) -> Response:
    s = await _statement(db, viewer, line_id)
    return Response(
        statements.as_pdf(settings, s, datetime.now(UTC)),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{statements.filename(s, "pdf")}"',
            "Cache-Control": "no-store",
        },
    )


# --- Admins: runs ---------------------------------------------------------------------------


async def _run_out(db: DbSession, run: PayoutRun) -> PayoutRunOut:
    totals = await db.execute(
        select(
            func.coalesce(func.sum(PayoutLine.payable_kobo).filter(PayoutLine.status == "pay"), 0),
            func.count().filter(PayoutLine.status == "pay"),
        ).where(PayoutLine.run_id == run.id)
    )
    payable, paying = totals.one()
    return PayoutRunOut(
        id=str(run.id),
        month=run.month,
        status=run.status,
        digest=run.digest,
        figures=run.figures,
        prepared_by=str(run.prepared_by) if run.prepared_by else None,
        prepared_at=run.prepared_at,
        approved_by=str(run.approved_by) if run.approved_by else None,
        approved_at=run.approved_at,
        total_payable_kobo=int(payable),
        paying=int(paying),
    )


async def _detail(db: DbSession, run: PayoutRun) -> PayoutRunDetail:
    base = await _run_out(db, run)
    lines = list(
        await db.scalars(
            select(PayoutLine)
            .where(PayoutLine.run_id == run.id)
            .order_by(PayoutLine.payable_kobo.desc(), PayoutLine.producer_name)
        )
    )
    earnings = list(await db.scalars(select(PayoutEarning).where(PayoutEarning.run_id == run.id)))
    moves = list(
        await db.scalars(
            select(PayoutTransfer)
            .where(PayoutTransfer.line_id.in_([line.id for line in lines]))
            .order_by(PayoutTransfer.attempt)
        )
    )
    out = []
    for line in lines:
        out.append(
            PayoutLineOut(
                id=str(line.id),
                producer_id=str(line.producer_id) if line.producer_id else None,
                producer_name=line.producer_name,
                producer_email=line.producer_email,
                licensor=line.licensor,
                earnings_kobo=line.earnings_kobo,
                withholding_kobo=line.withholding_kobo,
                reserve_kobo=line.reserve_kobo,
                released_kobo=line.released_kobo,
                carried_kobo=line.carried_kobo,
                payable_kobo=line.payable_kobo,
                status=line.status,
                bank_name=line.bank_name,
                account_last4=line.account_last4,
                account_name=line.account_name,
                name_differs=line.name_differs,
                earnings=[
                    PayoutEarningOut(
                        title_id=e.title_id,
                        title_name=e.title_name,
                        kind=e.kind,
                        views=e.views,
                        qualified_minutes=round(e.qualified_seconds / 60, 1),
                        excluded_minutes=round(e.excluded_seconds / 60, 1),
                        gross_kobo=e.gross_kobo,
                        fees_kobo=e.fees_kobo,
                        share_bp=e.share_bp,
                        share_kobo=e.share_kobo,
                    )
                    for e in earnings
                    if e.producer_id == line.producer_id
                ],
                transfers=[
                    PayoutTransferOut(
                        id=str(t.id),
                        attempt=t.attempt,
                        reference=t.reference,
                        amount_kobo=t.amount_kobo,
                        status=t.status,
                        failure=t.failure,
                        completed_at=t.completed_at,
                    )
                    for t in moves
                    if t.line_id == line.id
                ],
            )
        )
    return PayoutRunDetail(**base.model_dump(), lines=out)


@router.get("/runs", response_model=list[PayoutRunOut])
async def list_runs(_admin: Admins, db: DbSession, response: Response) -> list[PayoutRunOut]:
    _no_store(response)
    rows = await db.scalars(
        select(PayoutRun)
        .where(PayoutRun.status.in_(("draft", "approved")))
        .order_by(PayoutRun.month.desc())
        .limit(60)
    )
    return [await _run_out(db, r) for r in rows]


@router.post("/runs", response_model=PayoutRunDetail, status_code=201)
async def prepare(
    body: PayoutPrepareIn, admin: Admins, db: DbSession, settings: AppSettings
) -> PayoutRunDetail:
    run = await runs.prepare(db, settings, admin.user.id, runs.parse_month(body.month))
    return await _detail(db, run)


async def _run(db: DbSession, run_id: uuid.UUID) -> PayoutRun:
    run = await db.get(PayoutRun, run_id)
    if run is None or run.status == "discarded":
        raise AppError("PAYOUT_RUN_NOT_FOUND", "No such payout run.", 404)
    return run


@router.get("/runs/{run_id}", response_model=PayoutRunDetail)
async def get_run(
    run_id: uuid.UUID, _admin: Admins, db: DbSession, response: Response
) -> PayoutRunDetail:
    _no_store(response)
    return await _detail(db, await _run(db, run_id))


@router.post("/runs/{run_id}/approve", response_model=PayoutRunDetail)
async def approve(
    run_id: uuid.UUID,
    body: PayoutApproveIn,
    admin: Admins,
    db: DbSession,
    settings: AppSettings,
    queue: QueueDep,
) -> PayoutRunDetail:
    run = await runs.approve(db, settings, admin.user.id, run_id, body.digest, queue)
    return await _detail(db, run)


@router.delete("/runs/{run_id}", status_code=204)
async def discard(run_id: uuid.UUID, admin: Admins, db: DbSession) -> Response:
    await runs.discard(db, admin.user.id, run_id)
    return Response(status_code=204)


@router.get("/export.csv")
async def export(admin: Admins, db: DbSession) -> Response:
    await record(
        db, actor=admin.user.id, action="payouts.exported", target_type="payout_run", target_id=None
    )
    await db.commit()
    return Response(
        await statements.export(db),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="afterglow-payouts.csv"',
            "Cache-Control": "no-store",
        },
    )


# --- Admins: ad revenue ---------------------------------------------------------------------


def _ad(row: AdRevenue) -> AdRevenueOut:
    return AdRevenueOut(
        id=str(row.id),
        month=row.month,
        sponsor=row.sponsor,
        ad_id=row.ad_id,
        amount_kobo=row.amount_kobo,
        vat_kobo=row.vat_kobo,
        net_kobo=row.net_kobo,
        note=row.note,
        created_at=row.created_at,
    )


async def _month_open(db: DbSession, month: object) -> None:
    approved = await db.scalar(
        select(PayoutRun.id).where(PayoutRun.month == month, PayoutRun.status == "approved")
    )
    if approved is not None:
        raise AppError("PAYOUT_RUN_APPROVED", "That month has already been paid out.", 409)


@router.get("/ad-revenue", response_model=list[AdRevenueOut])
async def list_ad_revenue(_admin: Admins, db: DbSession) -> list[AdRevenueOut]:
    rows = await db.scalars(
        select(AdRevenue).order_by(AdRevenue.month.desc(), AdRevenue.created_at.desc()).limit(200)
    )
    return [_ad(r) for r in rows]


@router.post("/ad-revenue", response_model=AdRevenueOut, status_code=201)
async def add_ad_revenue(
    body: AdRevenueIn, admin: Admins, db: DbSession, settings: AppSettings
) -> AdRevenueOut:
    month = runs.parse_month(body.month)
    if month > runs.current_month(settings):
        raise AppError("PAYOUT_MONTH_INVALID", "That month hasn't started yet.", 422)
    await _month_open(db, month)
    split = prices.split(round(body.amount_ngn * 100), prices.rate_bp(settings))
    row = AdRevenue(
        month=month,
        sponsor=body.sponsor.strip(),
        ad_id=body.ad_id or None,
        amount_kobo=split.amount_kobo,
        vat_kobo=split.vat_kobo,
        net_kobo=split.net_kobo,
        note=body.note.strip(),
        recorded_by=admin.user.id,
    )
    db.add(row)
    await db.flush()
    await record(
        db,
        actor=admin.user.id,
        action="payouts.ad_revenue_recorded",
        target_type="ad_revenue",
        target_id=str(row.id),
        details={
            "month": month.isoformat(),
            "sponsor": row.sponsor,
            "amount_kobo": row.amount_kobo,
        },
    )
    await db.commit()
    await db.refresh(row)
    return _ad(row)


@router.delete("/ad-revenue/{entry_id}", status_code=204)
async def delete_ad_revenue(entry_id: uuid.UUID, admin: Admins, db: DbSession) -> Response:
    row = await db.get(AdRevenue, entry_id)
    if row is None:
        raise AppError("AD_REVENUE_NOT_FOUND", "No such entry.", 404)
    await _month_open(db, row.month)
    await db.delete(row)
    await record(
        db,
        actor=admin.user.id,
        action="payouts.ad_revenue_deleted",
        target_type="ad_revenue",
        target_id=str(entry_id),
        details={"month": row.month.isoformat(), "amount_kobo": row.amount_kobo},
    )
    await db.commit()
    return Response(status_code=204)


# --- Admins: suspicious watch time ------------------------------------------------------------


@router.get("/flags", response_model=list[WatchFlagOut])
async def list_flags(
    _admin: Admins,
    db: DbSession,
    settings: AppSettings,
    month: Annotated[str, Query(pattern=r"^\d{4}-\d{2}$")],
) -> list[WatchFlagOut]:
    start, end = runs.month_bounds(settings, runs.parse_month(month))
    return [
        WatchFlagOut(
            session_id=f.session_id,
            reason=f.reason,
            note=f.note,
            title_id=s.title_id,
            user_id=str(s.user_id) if s.user_id else None,
            qualified_at=s.qualified_at,
            credited_minutes=round(s.credited_seconds / 60, 1),
            device=s.device,
            cleared_at=f.cleared_at,
            clear_note=f.clear_note,
        )
        for f, s in await fraud.flags_for(db, start, end)
    ]


@router.post("/flags", status_code=201)
async def add_flag(body: WatchFlagIn, admin: Admins, db: DbSession) -> dict[str, str]:
    await fraud.flag(db, admin.user.id, body.session_id, body.note)
    return {"status": "flagged"}


@router.post("/flags/{session_id}/{reason}/clear")
async def clear_flag(
    session_id: str, reason: str, body: FlagClearIn, admin: Admins, db: DbSession
) -> dict[str, str]:
    await fraud.clear(db, admin.user.id, session_id, reason, body.note)
    return {"status": "cleared"}


@router.get("/blocklist", response_model=list[PayoutBlockOut])
async def blocklist(_admin: Admins, db: DbSession) -> list[PayoutBlockOut]:
    rows = await db.execute(
        select(PayoutBlock, User)
        .join(User, User.id == PayoutBlock.user_id)
        .order_by(PayoutBlock.created_at.desc())
    )
    return [
        PayoutBlockOut(
            user_id=str(b.user_id),
            display_name=u.display_name,
            reason=b.reason,
            created_at=b.created_at,
        )
        for b, u in rows
    ]


@router.post("/blocklist", status_code=201)
async def block(body: PayoutBlockIn, admin: Admins, db: DbSession) -> dict[str, str]:
    try:
        uid = uuid.UUID(body.user_id)
    except ValueError as exc:
        raise AppError("USER_NOT_FOUND", "No such account.", 404) from exc
    if await db.get(User, uid) is None:
        raise AppError("USER_NOT_FOUND", "No such account.", 404)
    await fraud.block(db, admin.user.id, uid, body.reason)
    return {"status": "blocked"}


@router.delete("/blocklist/{user_id}", status_code=204)
async def unblock(user_id: uuid.UUID, admin: Admins, db: DbSession) -> Response:
    await fraud.unblock(db, admin.user.id, user_id)
    return Response(status_code=204)

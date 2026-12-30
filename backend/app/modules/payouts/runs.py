"""Monthly payout runs (D-114, D-117): the pool, each producer's earnings, the run's lines, and
the two steps an admin takes, prepare and approve."""

import hashlib
import json
import uuid
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_FLOOR, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.billing.models import Payment, Refund
from app.modules.catalogue.models import Title
from app.modules.onboarding.models import LicenceAcceptance
from app.modules.payouts import accounts, fraud
from app.modules.payouts.models import (
    AdRevenue,
    LedgerEntry,
    PayoutEarning,
    PayoutLine,
    PayoutRun,
    PayoutTransfer,
)
from app.modules.users.models import User

TransferQueue = Callable[[str], None]

SUBSCRIPTIONS = ("premium", "premium_renewal")
TICKETS = ("ticket", "party_tickets")


def celery_transfer_queue(transfer_id: str) -> None:
    from app.workers.tasks.payouts import send_transfer

    send_transfer.apply_async(kwargs={"transfer_id": transfer_id}, queue="default")


def now() -> datetime:
    return datetime.now(UTC)


def month_bounds(settings: Settings, month: date) -> tuple[datetime, datetime]:
    zone = ZoneInfo(settings.payout_timezone)
    start = datetime(month.year, month.month, 1, tzinfo=zone)
    nxt = date(month.year + month.month // 12, month.month % 12 + 1, 1)
    end = datetime(nxt.year, nxt.month, 1, tzinfo=zone)
    return start.astimezone(UTC), end.astimezone(UTC)


def current_month(settings: Settings, at: datetime | None = None) -> date:
    local = (at or now()).astimezone(ZoneInfo(settings.payout_timezone))
    return date(local.year, local.month, 1)


def parse_month(value: str) -> date:
    try:
        year, month = (int(part) for part in value.split("-"))
        return date(year, month, 1)
    except ValueError as exc:
        raise AppError("PAYOUT_MONTH_INVALID", "Give the month as YYYY-MM.", 422) from exc


def months_between(earlier: date, later: date) -> int:
    return (later.year - earlier.year) * 12 + later.month - earlier.month


def share_of(amount: int, bp: int) -> int:
    """`amount * bp / 10000`, rounded toward zero (a negative month takes back no more)."""
    return amount * bp // 10_000 if amount >= 0 else -((-amount) * bp // 10_000)


def proportion(amount: int, part: Decimal, whole: Decimal) -> int:
    if whole <= 0:
        return 0
    return int((Decimal(amount) * part / whole).to_integral_value(rounding=ROUND_FLOOR))


# --- The month's figures ---------------------------------------------------------------------


@dataclass
class Pool:
    subscriptions_kobo: int = 0
    subscription_fees_kobo: int = 0
    ads_kobo: int = 0
    refunds_kobo: int = 0
    carried_in_kobo: int = 0

    @property
    def gross_kobo(self) -> int:
        return self.subscriptions_kobo + self.ads_kobo - self.refunds_kobo + self.carried_in_kobo

    @property
    def net_kobo(self) -> int:
        return self.gross_kobo - self.subscription_fees_kobo


@dataclass
class Earning:
    producer_id: uuid.UUID
    title_id: str
    title_name: str
    kind: str
    share_bp: int
    views: int = 0
    qualified_seconds: float = 0.0
    excluded_seconds: float = 0.0
    gross_kobo: int = 0
    fees_kobo: int = 0

    @property
    def share_kobo(self) -> int:
        return share_of(self.gross_kobo - self.fees_kobo, self.share_bp)


@dataclass
class Draft:
    month: date
    pool: Pool
    total_seconds: float
    excluded_seconds: float
    platform_seconds: float
    flags_added: dict[str, int]
    earnings: list[Earning] = field(default_factory=list)


async def _pool(db: AsyncSession, settings: Settings, month: date) -> Pool:
    start, end = month_bounds(settings, month)
    pool = Pool()
    monthly = (
        await db.execute(
            select(
                func.coalesce(func.sum(Payment.net_kobo), 0),
                func.coalesce(func.sum(Payment.fees_kobo), 0),
            ).where(
                Payment.purpose.in_(SUBSCRIPTIONS),
                Payment.status == "success",
                Payment.interval != "yearly",
                Payment.paid_at >= start,
                Payment.paid_at < end,
            )
        )
    ).one()
    pool.subscriptions_kobo, pool.subscription_fees_kobo = int(monthly[0]), int(monthly[1])
    # A yearly payment is spread over its twelve months; the first takes the remainder.
    first, _ = month_bounds(settings, _shift(month, -11))
    zone = ZoneInfo(settings.payout_timezone)
    yearly = await db.execute(
        select(Payment.paid_at, Payment.net_kobo, Payment.fees_kobo).where(
            Payment.purpose.in_(SUBSCRIPTIONS),
            Payment.status == "success",
            Payment.interval == "yearly",
            Payment.paid_at >= first,
            Payment.paid_at < end,
        )
    )
    for paid_at, net, fees in yearly:
        if paid_at is None:
            continue
        local = paid_at.astimezone(zone)
        k = months_between(date(local.year, local.month, 1), month)
        pool.subscriptions_kobo += net // 12 + (net % 12 if k == 0 else 0)
        pool.subscription_fees_kobo += fees // 12 + (fees % 12 if k == 0 else 0)
    pool.ads_kobo = int(
        await db.scalar(
            select(func.coalesce(func.sum(AdRevenue.net_kobo), 0)).where(AdRevenue.month == month)
        )
        or 0
    )
    refunds = await db.execute(
        select(Refund.amount_kobo, Payment.net_kobo, Payment.amount_kobo)
        .join(Payment, Payment.id == Refund.payment_id)
        .where(
            Payment.purpose.in_(SUBSCRIPTIONS),
            Refund.status == "processed",
            Refund.processed_at >= start,
            Refund.processed_at < end,
        )
    )
    pool.refunds_kobo = sum(r * net // amount for r, net, amount in refunds if amount)
    previous = await db.scalar(
        select(PayoutRun)
        .where(PayoutRun.status == "approved", PayoutRun.month < month)
        .order_by(PayoutRun.month.desc())
        .limit(1)
    )
    if previous is not None:
        pool.carried_in_kobo = min(0, int(previous.figures.get("carried_out_kobo", 0)))
    return pool


def _shift(month: date, months: int) -> date:
    index = month.year * 12 + month.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


# Qualified seconds per title and the acceptance in effect when each session qualified.
_WATCH = """
SELECT s.title_id, a.user_id, a.revenue_share_bp,
       count(*) FILTER (WHERE NOT s.flagged) AS views,
       coalesce(sum(s.credited_seconds) FILTER (WHERE NOT s.flagged), 0) AS qualified,
       coalesce(sum(s.credited_seconds) FILTER (WHERE s.flagged), 0) AS excluded
FROM (
    SELECT ps.*, EXISTS (
        SELECT 1 FROM watch_flags f WHERE f.session_id = ps.id AND f.cleared_at IS NULL
    ) AS flagged
    FROM playback_sessions ps
    WHERE ps.qualified_at >= :start AND ps.qualified_at < :end
      AND NOT EXISTS (
        SELECT 1 FROM premieres p
        WHERE p.title_id = ps.title_id AND ps.qualified_at >= p.starts_at
          AND ps.qualified_at < p.ends_at
      )
) s
LEFT JOIN LATERAL (
    SELECT la.user_id, la.revenue_share_bp FROM licence_acceptances la
    WHERE la.title_id = s.title_id AND la.user_id IS NOT NULL
      AND la.accepted_at <= s.qualified_at
      AND (la.superseded_at IS NULL OR la.superseded_at > s.qualified_at)
      AND la.revenue_effective_from <= (s.qualified_at AT TIME ZONE :tz)::date
    ORDER BY la.accepted_at DESC LIMIT 1
) a ON TRUE
GROUP BY s.title_id, a.user_id, a.revenue_share_bp
"""

# Premiere watch time, for the statement only: tickets already pay for it.
_PREMIERE_WATCH = """
SELECT ps.title_id,
       coalesce(sum(ps.credited_seconds) FILTER (WHERE f.session_id IS NULL), 0),
       coalesce(sum(ps.credited_seconds) FILTER (WHERE f.session_id IS NOT NULL), 0)
FROM playback_sessions ps
JOIN premieres p ON p.title_id = ps.title_id
     AND ps.qualified_at >= p.starts_at AND ps.qualified_at < p.ends_at
LEFT JOIN LATERAL (
    SELECT session_id FROM watch_flags w
    WHERE w.session_id = ps.id AND w.cleared_at IS NULL LIMIT 1
) f ON TRUE
WHERE ps.qualified_at >= :start AND ps.qualified_at < :end
GROUP BY ps.title_id
"""


async def _acceptance_at(
    db: AsyncSession, settings: Settings, title_id: str, at: datetime
) -> LicenceAcceptance | None:
    day = at.astimezone(ZoneInfo(settings.payout_timezone)).date()
    return await db.scalar(
        select(LicenceAcceptance)
        .where(
            LicenceAcceptance.title_id == title_id,
            LicenceAcceptance.user_id.is_not(None),
            LicenceAcceptance.accepted_at <= at,
            (LicenceAcceptance.superseded_at.is_(None)) | (LicenceAcceptance.superseded_at > at),
            LicenceAcceptance.revenue_effective_from <= day,
        )
        .order_by(LicenceAcceptance.accepted_at.desc())
        .limit(1)
    )


async def compute(db: AsyncSession, settings: Settings, month: date) -> Draft:
    start, end = month_bounds(settings, month)
    added = await fraud.check(db, settings, start, end)
    pool = await _pool(db, settings, month)
    names = {tid: name for tid, name in (await db.execute(select(Title.id, Title.title)))}
    params = {"start": start, "end": end, "tz": settings.payout_timezone}
    rows = list(await db.execute(text(_WATCH), params))
    total = sum(float(r[4]) for r in rows)
    excluded = sum(float(r[5]) for r in rows)
    draft = Draft(
        month=month,
        pool=pool,
        total_seconds=total,
        excluded_seconds=excluded,
        platform_seconds=sum(float(r[4]) for r in rows if r[1] is None),
        flags_added=added,
    )
    whole = Decimal(str(total))
    distributable = max(0, pool.net_kobo)
    gross = max(0, pool.gross_kobo) if pool.net_kobo > 0 else 0
    fees = gross - distributable
    for title_id, producer, bp, views, qualified, flagged in rows:
        if producer is None:
            continue
        part = Decimal(str(float(qualified)))
        draft.earnings.append(
            Earning(
                producer_id=producer,
                title_id=title_id,
                title_name=names.get(title_id) or title_id,
                kind="pool",
                share_bp=int(bp),
                views=int(views),
                qualified_seconds=float(qualified),
                excluded_seconds=float(flagged),
                gross_kobo=proportion(gross, part, whole),
                fees_kobo=proportion(fees, part, whole),
            )
        )
    await _premieres(db, settings, draft, names, start, end, params)
    return draft


async def _premieres(
    db: AsyncSession,
    settings: Settings,
    draft: Draft,
    names: dict[str, str],
    start: datetime,
    end: datetime,
    params: dict[str, Any],
) -> None:
    """Ticket revenue goes straight to the title's producer at their share (D-114)."""
    by_key: dict[tuple[uuid.UUID, str, int], Earning] = {}

    async def slot(title_id: str, at: datetime) -> Earning | None:
        acceptance = await _acceptance_at(db, settings, title_id, at)
        if acceptance is None or acceptance.user_id is None:
            return None
        key = (acceptance.user_id, title_id, acceptance.revenue_share_bp)
        if key not in by_key:
            by_key[key] = Earning(
                producer_id=acceptance.user_id,
                title_id=title_id,
                title_name=names.get(title_id, title_id),
                kind="premiere",
                share_bp=acceptance.revenue_share_bp,
            )
        return by_key[key]

    sold = await db.execute(
        select(Payment.title_id, Payment.paid_at, Payment.net_kobo, Payment.fees_kobo).where(
            Payment.purpose.in_(TICKETS),
            Payment.status == "success",
            Payment.title_id.is_not(None),
            Payment.paid_at >= start,
            Payment.paid_at < end,
        )
    )
    for title_id, paid_at, net, fees in sold:
        if title_id is None or paid_at is None:
            continue
        earning = await slot(title_id, paid_at)
        if earning is not None:
            earning.views += 1
            earning.gross_kobo += net
            earning.fees_kobo += fees
    refunded = await db.execute(
        select(
            Payment.title_id,
            Payment.paid_at,
            Refund.amount_kobo,
            Payment.net_kobo,
            Payment.amount_kobo,
        )
        .join(Payment, Payment.id == Refund.payment_id)
        .where(
            Payment.purpose.in_(TICKETS),
            Payment.title_id.is_not(None),
            Refund.status == "processed",
            Refund.processed_at >= start,
            Refund.processed_at < end,
        )
    )
    for title_id, paid_at, amount, net, total in refunded:
        if title_id is None or paid_at is None:
            continue
        earning = await slot(title_id, paid_at)
        if earning is not None and total:
            earning.gross_kobo -= amount * net // total
    watched = {
        tid: (float(q), float(x)) for tid, q, x in (await db.execute(text(_PREMIERE_WATCH), params))
    }
    for earning in by_key.values():
        earning.qualified_seconds, earning.excluded_seconds = watched.get(
            earning.title_id, (0.0, 0.0)
        )
        draft.earnings.append(earning)


# --- Prepare ---------------------------------------------------------------------------------


async def balance(db: AsyncSession, producer_id: uuid.UUID) -> int:
    return int(
        await db.scalar(
            select(func.coalesce(func.sum(LedgerEntry.amount_kobo), 0)).where(
                LedgerEntry.producer_id == producer_id
            )
        )
        or 0
    )


async def release_due(db: AsyncSession, at: datetime | None = None) -> int:
    """Reserves held for PAYOUT_RESERVE_DAYS return to the producer's balance (D-117)."""
    at = at or now()
    due = list(
        await db.scalars(
            select(LedgerEntry)
            .where(
                LedgerEntry.kind == "reserve_held",
                LedgerEntry.released_at.is_(None),
                LedgerEntry.release_at <= at,
            )
            .with_for_update(skip_locked=True)
        )
    )
    for held in due:
        held.released_at = at
        db.add(
            LedgerEntry(
                producer_id=held.producer_id,
                kind="reserve_released",
                amount_kobo=-held.amount_kobo,
                run_id=held.run_id,
            )
        )
        await record(
            db,
            actor=None,
            action="payouts.reserve_released",
            target_type="user",
            target_id=str(held.producer_id),
            details={"amount_kobo": -held.amount_kobo, "run_id": str(held.run_id)},
        )
    if due:
        await db.commit()
    return len(due)


def _names_differ(account_name: str | None, *names: str) -> bool:
    if not account_name:
        return False
    words = {w for w in account_name.lower().replace(",", " ").split() if len(w) > 1}
    theirs = {w for n in names for w in n.lower().replace(",", " ").split() if len(w) > 1}
    return bool(theirs) and not (words & theirs)


def digest_of(
    run_figures: dict[str, Any], lines: list[dict[str, Any]], earnings: list[dict[str, Any]]
) -> str:
    blob = json.dumps(
        {"figures": run_figures, "lines": lines, "earnings": earnings},
        sort_keys=True,
        default=str,
        separators=(",", ":"),
    )
    return hashlib.sha256(blob.encode()).hexdigest()


async def prepare(db: AsyncSession, settings: Settings, actor: uuid.UUID, month: date) -> PayoutRun:
    if month >= current_month(settings):
        raise AppError("PAYOUT_MONTH_OPEN", "A month can be paid out once it has ended.", 409)
    runs = list(
        await db.scalars(
            select(PayoutRun).where(PayoutRun.status.in_(("draft", "approved"))).with_for_update()
        )
    )
    if any(r.status == "approved" and r.month == month for r in runs):
        raise AppError("PAYOUT_RUN_APPROVED", "That month has already been approved.", 409)
    if any(r.status == "approved" and r.month > month for r in runs):
        raise AppError("PAYOUT_MONTH_OUT_OF_ORDER", "A later month has already been paid.", 409)
    other = next((r for r in runs if r.status == "draft" and r.month != month), None)
    if other is not None:
        raise AppError(
            "PAYOUT_DRAFT_OPEN",
            f"Approve or discard the draft for {other.month:%B %Y} first.",
            409,
        )
    replaced = next((r for r in runs if r.status == "draft"), None)
    if replaced is not None:
        await db.delete(replaced)
        await db.flush()
    await accounts.promote_due(db)
    await release_due(db)
    draft = await compute(db, settings, month)
    at = now()
    run = PayoutRun(month=month, status="draft", digest="", figures={}, prepared_by=actor)
    db.add(run)
    await db.flush()

    per_producer: dict[uuid.UUID, list[Earning]] = defaultdict(list)
    for e in draft.earnings:
        per_producer[e.producer_id].append(e)
    owing = await db.execute(
        select(LedgerEntry.producer_id)
        .group_by(LedgerEntry.producer_id)
        .having(func.sum(LedgerEntry.amount_kobo) != 0)
    )
    for (pid,) in owing:
        per_producer.setdefault(pid, [])
    last_approved = max((r.approved_at for r in runs if r.approved_at), default=None)

    line_rows: list[dict[str, Any]] = []
    earning_rows: list[dict[str, Any]] = []
    for pid, items in sorted(per_producer.items(), key=lambda kv: str(kv[0])):
        user = await db.get(User, pid)
        if user is None:
            continue
        earned = sum(e.share_kobo for e in items)
        withheld = (
            share_of(earned, round(settings.payout_withholding_pct * 100)) if earned > 0 else 0
        )
        reserve = (
            share_of(earned - withheld, round(settings.payout_reserve_pct * 100))
            if earned - withheld > 0
            else 0
        )
        carried = await balance(db, pid)
        released_q = select(func.coalesce(func.sum(LedgerEntry.amount_kobo), 0)).where(
            LedgerEntry.producer_id == pid, LedgerEntry.kind == "reserve_released"
        )
        if last_approved is not None:
            released_q = released_q.where(LedgerEntry.created_at > last_approved)
        released = int(await db.scalar(released_q) or 0)
        payable = carried + earned - withheld - reserve
        active, pending = await accounts.current(db, pid)
        problem = accounts.usable(active, pending, at)
        if payable <= 0:
            status = "nothing_due"
        elif problem is not None:
            status = problem
        elif payable < settings.payout_minimum_ngn * 100:
            status = "below_minimum"
        else:
            status = "pay"
        licensors = sorted(
            {
                lic
                for (lic,) in (
                    await db.execute(
                        select(LicenceAcceptance.licensor).where(
                            LicenceAcceptance.user_id == pid,
                            LicenceAcceptance.superseded_at.is_(None),
                        )
                    )
                )
            }
        )
        licensor = "; ".join(licensors)[:300]
        line = PayoutLine(
            run_id=run.id,
            producer_id=pid,
            producer_name=user.display_name,
            producer_email=user.email,
            licensor=licensor,
            earnings_kobo=earned,
            withholding_kobo=withheld,
            reserve_kobo=reserve,
            released_kobo=released,
            carried_kobo=carried,
            payable_kobo=payable,
            status=status,
            account_id=active.id if active else None,
            bank_name=active.bank_name if active else None,
            account_last4=active.last4 if active else None,
            account_name=active.account_name if active else None,
            name_differs=_names_differ(
                active.account_name if active else None, *licensors, user.display_name
            ),
        )
        db.add(line)
        line_rows.append(
            {
                "producer": str(pid),
                "earned": earned,
                "withheld": withheld,
                "reserve": reserve,
                "released": released,
                "carried": carried,
                "payable": payable,
                "status": status,
                "account": str(line.account_id),
            }
        )
        for e in items:
            db.add(
                PayoutEarning(
                    run_id=run.id,
                    producer_id=pid,
                    title_id=e.title_id,
                    title_name=e.title_name[:200],
                    kind=e.kind,
                    views=e.views,
                    qualified_seconds=e.qualified_seconds,
                    excluded_seconds=e.excluded_seconds,
                    gross_kobo=e.gross_kobo,
                    fees_kobo=e.fees_kobo,
                    share_bp=e.share_bp,
                    share_kobo=e.share_kobo,
                )
            )
            earning_rows.append(
                {
                    "producer": str(pid),
                    "title": e.title_id,
                    "kind": e.kind,
                    "bp": e.share_bp,
                    "views": e.views,
                    "seconds": round(e.qualified_seconds, 3),
                    "gross": e.gross_kobo,
                    "fees": e.fees_kobo,
                }
            )
    pool = draft.pool
    figures = {
        "month": month.isoformat(),
        "timezone": settings.payout_timezone,
        "subscriptions_kobo": pool.subscriptions_kobo,
        "subscription_fees_kobo": pool.subscription_fees_kobo,
        "ads_kobo": pool.ads_kobo,
        "refunds_kobo": pool.refunds_kobo,
        "carried_in_kobo": pool.carried_in_kobo,
        "pool_kobo": max(0, pool.net_kobo),
        "carried_out_kobo": min(0, pool.net_kobo),
        "qualified_seconds": round(draft.total_seconds, 3),
        "excluded_seconds": round(draft.excluded_seconds, 3),
        "platform_seconds": round(draft.platform_seconds, 3),
        "flags_added": draft.flags_added,
        "withholding_pct": settings.payout_withholding_pct,
        "reserve_pct": settings.payout_reserve_pct,
        "reserve_days": settings.payout_reserve_days,
        "minimum_kobo": settings.payout_minimum_ngn * 100,
    }
    run.figures = figures
    run.digest = digest_of(figures, line_rows, earning_rows)
    await record(
        db,
        actor=actor,
        action="payouts.run_prepared",
        target_type="payout_run",
        target_id=str(run.id),
        details={"month": month.isoformat(), "digest": run.digest, "lines": len(line_rows)},
    )
    await db.commit()
    await db.refresh(run)
    return run


# --- Approve and discard -----------------------------------------------------------------------


def reference_for(run: PayoutRun, line: PayoutLine, attempt: int) -> str:
    return f"agpay-{run.month:%Y%m}-{line.id.hex[:16]}-{attempt}"


async def approve(
    db: AsyncSession,
    settings: Settings,
    actor: uuid.UUID,
    run_id: uuid.UUID,
    digest: str,
    queue: TransferQueue,
) -> PayoutRun:
    run = await db.scalar(select(PayoutRun).where(PayoutRun.id == run_id).with_for_update())
    if run is None:
        raise AppError("PAYOUT_RUN_NOT_FOUND", "No such payout run.", 404)
    if run.status != "draft":
        raise AppError("PAYOUT_RUN_NOT_DRAFT", "Only a draft can be approved.", 409)
    if digest != run.digest:
        raise AppError(
            "PAYOUT_RUN_CHANGED", "This draft changed since you reviewed it. Review it again.", 409
        )
    if settings.payouts_two_person and run.prepared_by == actor:
        raise AppError("PAYOUT_SECOND_ADMIN", "Another admin must approve a run you prepared.", 403)
    lines = list(await db.scalars(select(PayoutLine).where(PayoutLine.run_id == run.id)))
    for line in lines:
        if (
            line.producer_id is not None
            and await balance(db, line.producer_id) != line.carried_kobo
        ):
            raise AppError(
                "PAYOUT_RUN_CHANGED",
                "A balance changed since this draft was prepared. Prepare it again.",
                409,
            )
    at = now()
    release_at = at + timedelta(days=settings.payout_reserve_days)
    queued: list[PayoutTransfer] = []
    for line in lines:
        pid = line.producer_id
        if pid is None:
            continue
        for kind, amount, extra in (
            ("earning", line.earnings_kobo, {}),
            ("withholding", -line.withholding_kobo, {}),
            ("reserve_held", -line.reserve_kobo, {"release_at": release_at}),
        ):
            if amount:
                db.add(
                    LedgerEntry(
                        producer_id=pid, kind=kind, amount_kobo=amount, run_id=run.id, **extra
                    )
                )
        if line.status != "pay":
            continue
        active, pending = await accounts.current(db, pid)
        problem = accounts.usable(active, pending, at)
        if problem is not None or active is None or active.id != line.account_id:
            line.status = problem or "account_on_hold"
            await record(
                db,
                actor=actor,
                action="payouts.line_held",
                target_type="payout_line",
                target_id=str(line.id),
                details={"reason": line.status},
            )
            continue
        transfer = PayoutTransfer(
            line_id=line.id,
            attempt=1,
            reference=reference_for(run, line, 1),
            amount_kobo=line.payable_kobo,
            recipient_code=active.recipient_code,
            status="queued",
        )
        db.add(transfer)
        await db.flush()
        db.add(
            LedgerEntry(
                producer_id=pid,
                kind="payout",
                amount_kobo=-line.payable_kobo,
                run_id=run.id,
                transfer_id=transfer.id,
            )
        )
        queued.append(transfer)
    run.status, run.approved_by, run.approved_at = "approved", actor, at
    await record(
        db,
        actor=actor,
        action="payouts.run_approved",
        target_type="payout_run",
        target_id=str(run.id),
        details={
            "month": run.month.isoformat(),
            "digest": run.digest,
            "transfers": len(queued),
            "total_kobo": sum(t.amount_kobo for t in queued),
        },
    )
    await db.commit()
    for transfer in queued:
        queue(str(transfer.id))
    return run


async def discard(db: AsyncSession, actor: uuid.UUID, run_id: uuid.UUID) -> None:
    run = await db.scalar(select(PayoutRun).where(PayoutRun.id == run_id).with_for_update())
    if run is None:
        raise AppError("PAYOUT_RUN_NOT_FOUND", "No such payout run.", 404)
    if run.status != "draft":
        raise AppError("PAYOUT_RUN_NOT_DRAFT", "Only a draft can be discarded.", 409)
    run.status, run.discarded_at = "discarded", now()
    await db.execute(delete(PayoutEarning).where(PayoutEarning.run_id == run.id))
    await db.execute(delete(PayoutLine).where(PayoutLine.run_id == run.id))
    await record(
        db,
        actor=actor,
        action="payouts.run_discarded",
        target_type="payout_run",
        target_id=str(run.id),
        details={"month": run.month.isoformat()},
    )
    await db.commit()

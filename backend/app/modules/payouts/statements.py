"""Statements per producer per run, as CSV and PDF, and the accountant export (D-118)."""

import csv
import io
import uuid
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.payouts.models import PayoutEarning, PayoutLine, PayoutRun, PayoutTransfer
from app.modules.payouts.pdf import WIDTH, Document, Page

STATUS_TEXT = {
    "pay": "Paid",
    "below_minimum": "Below the minimum: carried to next month",
    "no_account": "No payout account: carried to next month",
    "account_on_hold": "Payout account on hold: carried to next month",
    "nothing_due": "Nothing due",
}


def amount(kobo: int) -> str:
    """NGN 1,234.50 (PDF fonts have no naira sign)."""
    sign = "-" if kobo < 0 else ""
    whole, part = divmod(abs(kobo), 100)
    return f"{sign}NGN {whole:,}.{part:02d}"


def minutes(seconds: float) -> str:
    return f"{seconds / 60:,.1f}"


async def latest_transfers(
    db: AsyncSession, line_ids: list[uuid.UUID]
) -> dict[uuid.UUID, PayoutTransfer]:
    """The latest transfer attempt of each line, in one query."""
    if not line_ids:
        return {}
    found = await db.scalars(
        select(PayoutTransfer)
        .where(PayoutTransfer.line_id.in_(line_ids))
        .ext(distinct_on(PayoutTransfer.line_id))
        .order_by(PayoutTransfer.line_id, PayoutTransfer.attempt.desc())
    )
    return {t.line_id: t for t in found}


@dataclass
class Statement:
    run: PayoutRun
    line: PayoutLine
    earnings: list[PayoutEarning]
    transfer: PayoutTransfer | None

    @property
    def reference(self) -> str:
        return self.transfer.reference if self.transfer else ""

    @property
    def transfer_status(self) -> str:
        return self.transfer.status if self.transfer else ""

    @property
    def paid_kobo(self) -> int:
        return self.line.payable_kobo if self.line.status == "pay" else 0


async def load(db: AsyncSession, line_id: uuid.UUID) -> Statement:
    line = await db.get(PayoutLine, line_id)
    run = await db.get(PayoutRun, line.run_id) if line else None
    if line is None or run is None:
        raise AppError("PAYOUT_STATEMENT_NOT_FOUND", "No such statement.", 404)
    earnings = list(
        await db.scalars(
            select(PayoutEarning)
            .where(PayoutEarning.run_id == run.id, PayoutEarning.producer_id == line.producer_id)
            .order_by(PayoutEarning.kind, PayoutEarning.title_name)
        )
    )
    transfer = await db.scalar(
        select(PayoutTransfer)
        .where(PayoutTransfer.line_id == line.id)
        .order_by(PayoutTransfer.attempt.desc())
        .limit(1)
    )
    return Statement(run=run, line=line, earnings=earnings, transfer=transfer)


def filename(s: Statement, ext: str) -> str:
    return f"afterglow-statement-{s.run.month:%Y-%m}-{s.line.id.hex[:8]}.{ext}"


def as_csv(s: Statement) -> str:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Statement", f"{s.run.month:%B %Y}"])
    w.writerow(["Producer", s.line.producer_name])
    w.writerow(["Licensor", s.line.licensor])
    w.writerow(["Status", "draft" if s.run.status == "draft" else s.run.status])
    w.writerow([])
    w.writerow(
        [
            "title",
            "source",
            "views",
            "qualified_minutes",
            "excluded_minutes",
            "gross_ngn",
            "paystack_fees_ngn",
            "share_pct",
            "share_ngn",
        ]
    )
    for e in s.earnings:
        w.writerow(
            [
                e.title_name,
                "premiere tickets" if e.kind == "premiere" else "monthly pool",
                e.views,
                f"{e.qualified_seconds / 60:.1f}",
                f"{e.excluded_seconds / 60:.1f}",
                f"{e.gross_kobo / 100:.2f}",
                f"{e.fees_kobo / 100:.2f}",
                f"{e.share_bp / 100:g}",
                f"{e.share_kobo / 100:.2f}",
            ]
        )
    w.writerow([])
    for label, kobo in (
        ("share_ngn", s.line.earnings_kobo),
        ("withholding_ngn", -s.line.withholding_kobo),
        ("reserve_held_ngn", -s.line.reserve_kobo),
        ("balance_brought_forward_ngn", s.line.carried_kobo),
        ("of_which_reserve_released_ngn", s.line.released_kobo),
        ("payable_ngn", s.line.payable_kobo),
        ("net_paid_ngn", s.paid_kobo),
    ):
        w.writerow([label, f"{kobo / 100:.2f}"])
    w.writerow(["status", STATUS_TEXT.get(s.line.status, s.line.status)])
    w.writerow(["transfer_reference", s.reference])
    w.writerow(["transfer_status", s.transfer_status])
    return out.getvalue()


def as_pdf(settings: Settings, s: Statement, at: datetime) -> bytes:
    doc = Document(title=f"Afterglow statement {s.run.month:%B %Y}")
    left, right = 48.0, WIDTH - 48.0
    page = doc.page()
    y = 64.0

    def heading(p: Page, top: float) -> float:
        p.text(left, top, settings.brand_name.upper(), 9, grey=0.35)
        p.text(left, top + 26, f"Earnings statement, {s.run.month:%B %Y}", 18, bold=True)
        p.text(left, top + 44, f"{s.line.producer_name}  ·  {s.line.licensor}"[:110], 9, grey=0.3)
        if s.run.status == "draft":
            p.text(right, top, "DRAFT: NOT APPROVED", 9, bold=True, align="right")
        return top + 66

    y = heading(page, y)
    cols = [left, 250, 300, 360, 420, 480, right]
    labels = ["Title", "Views", "Minutes", "Excluded", "Gross", "Fees", "Share"]

    def header(p: Page, top: float) -> float:
        p.text(left, top, labels[0], 8, bold=True)
        for i, label in enumerate(labels[1:]):
            p.text(cols[i + 2] - 4 if i < 5 else right, top, label, 8, bold=True, align="right")
        p.rule(left, top + 5, right)
        return top + 18

    y = header(page, y)
    for e in s.earnings:
        if y > 760:
            page = doc.page()
            y = header(page, heading(page, 64.0))
        name = e.title_name if len(e.title_name) <= 34 else e.title_name[:33] + "..."
        tag = "Premiere tickets" if e.kind == "premiere" else f"Pool, {e.share_bp / 100:g} %"
        page.text(left, y, name, 9)
        page.text(left, y + 11, tag, 7, grey=0.4)
        values = [
            f"{e.views:,}",
            minutes(e.qualified_seconds),
            minutes(e.excluded_seconds),
            amount(e.gross_kobo),
            amount(e.fees_kobo),
            amount(e.share_kobo),
        ]
        for i, value in enumerate(values):
            page.text(cols[i + 2] - 4 if i < 5 else right, y, value, 8, align="right")
        y += 26
    if not s.earnings:
        page.text(left, y, "No watch time or tickets this month.", 9, grey=0.4)
        y += 20
    if y > 640:
        page = doc.page()
        y = heading(page, 64.0)
    page.rule(left, y, right)
    y += 18
    rows = [
        ("Your share this month", s.line.earnings_kobo, False),
        (
            f"Withholding ({s.run.figures.get('withholding_pct', 0):g} %)",
            -s.line.withholding_kobo,
            False,
        ),
        (
            f"Reserve held ({s.run.figures.get('reserve_pct', 0):g} %, released after "
            f"{s.run.figures.get('reserve_days', 0)} days)",
            -s.line.reserve_kobo,
            False,
        ),
        ("Balance brought forward", s.line.carried_kobo, False),
        ("   of which reserve released", s.line.released_kobo, False),
        ("Payable", s.line.payable_kobo, True),
        ("Net paid", s.paid_kobo, True),
    ]
    for label, kobo, strong in rows:
        page.text(left, y, label, 10, bold=strong)
        page.text(right, y, amount(kobo), 10, bold=strong, align="right")
        y += 17
    y += 6
    page.text(left, y, STATUS_TEXT.get(s.line.status, s.line.status), 9, grey=0.3)
    y += 14
    if s.transfer:
        page.text(
            left,
            y,
            f"Transfer {s.reference}  ·  {s.transfer_status}"
            + (f"  ·  {s.line.bank_name} ••{s.line.account_last4}" if s.line.bank_name else ""),
            9,
            grey=0.3,
        )
        y += 14
    zone = ZoneInfo(settings.payout_timezone)
    page.text(
        left,
        800,
        f"Generated {at.astimezone(zone):%d %b %Y %H:%M} ({settings.payout_timezone}). "
        "Minutes are qualified watch time; excluded minutes were flagged as suspicious.",
        7,
        grey=0.45,
    )
    return doc.render()


async def export(db: AsyncSession) -> str:
    """Every approved run, one row per producer: for the accountant."""
    rows = await db.execute(
        select(PayoutRun, PayoutLine)
        .join(PayoutLine, PayoutLine.run_id == PayoutRun.id)
        .where(PayoutRun.status == "approved")
        .order_by(PayoutRun.month, PayoutLine.producer_name)
    )
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(
        [
            "month",
            "run_id",
            "approved_at",
            "producer_id",
            "producer",
            "licensor",
            "gross_ngn",
            "paystack_fees_ngn",
            "share_ngn",
            "withholding_ngn",
            "reserve_held_ngn",
            "balance_brought_forward_ngn",
            "reserve_released_ngn",
            "payable_ngn",
            "paid_ngn",
            "status",
            "bank",
            "account_last4",
            "account_name",
            "transfer_reference",
            "transfer_status",
            "qualified_minutes",
            "excluded_minutes",
        ]
    )
    found = list(rows.all())
    transfers = await latest_transfers(db, [line.id for _, line in found])
    by_line: dict[tuple[uuid.UUID, uuid.UUID | None], list[PayoutEarning]] = {}
    run_ids = list({run.id for run, _ in found})
    if run_ids:
        for e in await db.scalars(select(PayoutEarning).where(PayoutEarning.run_id.in_(run_ids))):
            by_line.setdefault((e.run_id, e.producer_id), []).append(e)
    for run, line in found:
        earnings = by_line.get((run.id, line.producer_id), [])
        transfer = transfers.get(line.id)
        paid = transfer is not None and transfer.status == "success"
        w.writerow(
            [
                f"{run.month:%Y-%m}",
                str(run.id),
                run.approved_at.isoformat() if run.approved_at else "",
                str(line.producer_id or ""),
                line.producer_name,
                line.licensor,
                f"{sum(e.gross_kobo for e in earnings) / 100:.2f}",
                f"{sum(e.fees_kobo for e in earnings) / 100:.2f}",
                f"{line.earnings_kobo / 100:.2f}",
                f"{line.withholding_kobo / 100:.2f}",
                f"{line.reserve_kobo / 100:.2f}",
                f"{line.carried_kobo / 100:.2f}",
                f"{line.released_kobo / 100:.2f}",
                f"{line.payable_kobo / 100:.2f}",
                f"{(line.payable_kobo if paid else 0) / 100:.2f}",
                line.status,
                line.bank_name or "",
                line.account_last4 or "",
                line.account_name or "",
                transfer.reference if transfer else "",
                transfer.status if transfer else "",
                f"{sum(e.qualified_seconds for e in earnings) / 60:.1f}",
                f"{sum(e.excluded_seconds for e in earnings) / 60:.1f}",
            ]
        )
    return out.getvalue()

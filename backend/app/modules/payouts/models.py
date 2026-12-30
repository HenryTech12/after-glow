"""Producer payouts (P3, D-114 to D-121).

- `payout_accounts`: a producer's bank account, resolved with Paystack, with its transfer
  recipient. A change waits out a hold (D-116) before it is used.
- `ad_revenue`: what sponsors paid for house ads in a month, recorded by an admin; it joins the
  pool (D-114).
- `watch_flags` and `payout_blocklist`: watch time left out as suspicious (D-115).
- `payout_runs`, `payout_earnings` (per producer per title), `payout_lines` (per producer) and
  `payout_transfers`: a month's run, prepared and then approved (D-117).
- `producer_ledger`: every movement of a producer's balance; the balance is its sum.
"""

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

ACCOUNT_STATUSES = ("active", "pending", "replaced", "cancelled")
FLAG_REASONS = (
    "blocked_account",
    "automation",
    "account_hours",
    "repeat_views",
    "shared_network",
    "manual",
)
RUN_STATUSES = ("draft", "approved", "discarded")
EARNING_KINDS = ("pool", "premiere")
LINE_STATUSES = (
    "pay",
    "below_minimum",
    "no_account",
    "account_on_hold",
    "nothing_due",
)
TRANSFER_STATUSES = ("queued", "pending", "otp", "success", "failed", "reversed", "unknown")
LEDGER_KINDS = (
    "earning",
    "withholding",
    "reserve_held",
    "reserve_released",
    "payout",
    "payout_returned",
)


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


class PayoutAccount(Base):
    __tablename__ = "payout_accounts"
    __table_args__ = (
        CheckConstraint(_in("status", ACCOUNT_STATUSES), name="status"),
        Index(
            "uq_payout_accounts_live",
            "user_id",
            "status",
            unique=True,
            postgresql_where=text("status IN ('active', 'pending')"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    bank_code: Mapped[str] = mapped_column(String(12), nullable=False)
    bank_name: Mapped[str] = mapped_column(String(120), nullable=False)
    # Encrypted with DATA_ENCRYPTION_KEY; Studio shows only the last four digits.
    account_number_enc: Mapped[str] = mapped_column(Text, nullable=False)
    last4: Mapped[str] = mapped_column(String(4), nullable=False)
    account_name: Mapped[str] = mapped_column(String(160), nullable=False)
    recipient_code: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    hold_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AdRevenue(Base):
    __tablename__ = "ad_revenue"
    __table_args__ = (
        CheckConstraint("amount_kobo > 0 AND vat_kobo >= 0 AND net_kobo >= 0", name="amounts"),
        CheckConstraint("vat_kobo + net_kobo = amount_kobo", name="split"),
        CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    month: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    sponsor: Mapped[str] = mapped_column(String(120), nullable=False)
    ad_id: Mapped[str | None] = mapped_column(String(24), ForeignKey("ads.id", ondelete="SET NULL"))
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    vat_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    net_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    note: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    recorded_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()


class PayoutBlock(Base):
    """An account whose watch time never counts for payouts (D-115)."""

    __tablename__ = "payout_blocklist"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    reason: Mapped[str] = mapped_column(String(300), nullable=False)
    blocked_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()


class WatchFlag(Base):
    __tablename__ = "watch_flags"
    __table_args__ = (CheckConstraint(_in("reason", FLAG_REASONS), name="reason"),)

    session_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("playback_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    reason: Mapped[str] = mapped_column(String(20), primary_key=True)
    note: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    flagged_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()
    cleared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cleared_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    clear_note: Mapped[str | None] = mapped_column(String(300))


class PayoutRun(Base):
    __tablename__ = "payout_runs"
    __table_args__ = (
        CheckConstraint(_in("status", RUN_STATUSES), name="status"),
        CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month"),
        Index(
            "uq_payout_runs_month",
            "month",
            unique=True,
            postgresql_where=text("status IN ('draft', 'approved')"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    month: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft")
    # A hash of every figure in the draft: approval names it, so only what was reviewed is paid.
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    # The pool and the settings it was worked out with (D-114), for the review and the export.
    figures: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    prepared_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    prepared_at: Mapped[datetime] = now_column()
    approved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    discarded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PayoutEarning(Base):
    """One producer's earning from one title in one run: the pool slice or the premiere."""

    __tablename__ = "payout_earnings"
    __table_args__ = (
        CheckConstraint(_in("kind", EARNING_KINDS), name="kind"),
        Index("ix_payout_earnings_run_producer", "run_id", "producer_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_runs.id", ondelete="CASCADE"), nullable=False
    )
    producer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    title_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="SET NULL")
    )
    title_name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    views: Mapped[int] = mapped_column(Integer, nullable=False)
    qualified_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    excluded_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    gross_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    fees_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    share_bp: Mapped[int] = mapped_column(Integer, nullable=False)
    share_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)


class PayoutLine(Base):
    __tablename__ = "payout_lines"
    __table_args__ = (
        CheckConstraint(_in("status", LINE_STATUSES), name="status"),
        Index("uq_payout_lines_run_producer", "run_id", "producer_id", unique=True),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_runs.id", ondelete="CASCADE"), nullable=False
    )
    producer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    producer_name: Mapped[str] = mapped_column(String(160), nullable=False)
    producer_email: Mapped[str] = mapped_column(String(320), nullable=False)
    licensor: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    earnings_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    withholding_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reserve_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    released_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    carried_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    payable_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_accounts.id", ondelete="SET NULL")
    )
    bank_name: Mapped[str | None] = mapped_column(String(120))
    account_last4: Mapped[str | None] = mapped_column(String(4))
    account_name: Mapped[str | None] = mapped_column(String(160))
    name_differs: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class PayoutTransfer(Base):
    __tablename__ = "payout_transfers"
    __table_args__ = (
        CheckConstraint(_in("status", TRANSFER_STATUSES), name="status"),
        CheckConstraint("amount_kobo > 0", name="amount"),
        # One live transfer a line: never two in flight, never a second once one succeeded.
        Index(
            "uq_payout_transfers_live",
            "line_id",
            unique=True,
            postgresql_where=text("status NOT IN ('failed', 'reversed')"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    line_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_lines.id", ondelete="CASCADE"), nullable=False
    )
    attempt: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    reference: Mapped[str] = mapped_column(String(50), nullable=False, unique=True)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    recipient_code: Mapped[str] = mapped_column(String(40), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="queued")
    transfer_code: Mapped[str | None] = mapped_column(String(40))
    failure: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LedgerEntry(Base):
    __tablename__ = "producer_ledger"
    __table_args__ = (
        CheckConstraint(_in("kind", LEDGER_KINDS), name="kind"),
        Index("ix_producer_ledger_producer", "producer_id", "created_at"),
        Index(
            "ix_producer_ledger_reserve_due",
            "release_at",
            postgresql_where=text("kind = 'reserve_held' AND released_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    producer_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    # Signed: what the movement does to the producer's balance.
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_runs.id", ondelete="SET NULL")
    )
    transfer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payout_transfers.id", ondelete="SET NULL")
    )
    # A reserve held back: when it is due, and when it was released.
    release_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()

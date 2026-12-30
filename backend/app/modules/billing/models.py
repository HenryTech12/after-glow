"""Money (P2, D-107 to D-109): every payment, the webhooks that spoke of them, refunds,
Premium subscriptions and the Paystack plan for each price.

`payments` is the ledger P3's revenue pool reads: one row per transaction, with the price it
was sold at split into VAT and net at the rate in force then, and the title it was for (a
premiere ticket) so revenue can be attributed. Rows are kept when an account is deleted (the
user link is cleared): financial records outlive the account.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

PURPOSES = ("premium", "premium_renewal", "ticket", "party_tickets")
PAYMENT_STATUSES = ("pending", "success", "failed", "abandoned")
REFUND_STATES = ("none", "pending", "partial", "full")
INTERVALS = ("monthly", "yearly")
SUBSCRIPTION_STATUSES = ("active", "non_renewing", "past_due", "ended")
LIVE_SUBSCRIPTION = "status IN ('active', 'non_renewing', 'past_due')"


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint(_in("purpose", PURPOSES), name="purpose"),
        CheckConstraint(_in("status", PAYMENT_STATUSES), name="status"),
        CheckConstraint(_in("refund_state", REFUND_STATES), name="refund_state"),
        CheckConstraint(
            "amount_kobo > 0 AND vat_kobo >= 0 AND net_kobo >= 0 "
            "AND vat_kobo + net_kobo = amount_kobo",
            name="amounts",
        ),
        CheckConstraint("refunded_kobo BETWEEN 0 AND amount_kobo", name="refunded"),
        CheckConstraint("interval IS NULL OR " + _in("interval", INTERVALS), name="interval"),
        Index("ix_payments_user", "user_id", "created_at"),
        Index("ix_payments_paid", "paid_at"),
        Index(
            "uq_payments_idempotency",
            "user_id",
            "idempotency_key",
            unique=True,
            postgresql_where=text("idempotency_key IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    reference: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    idempotency_key: Mapped[str | None] = mapped_column(String(80))
    purpose: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="pending")
    # What was bought: Premium (an interval; renews for a card subscription) or a premiere
    # ticket for a title, alone or as seats for a party.
    interval: Mapped[str | None] = mapped_column(String(10))
    renews: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    title_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="SET NULL"), index=True
    )
    party_id: Mapped[str | None] = mapped_column(String(24))
    seats: Mapped[int | None] = mapped_column(Integer)
    subscription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("subscriptions.id", ondelete="SET NULL"), index=True
    )
    # The price, VAT included, and its split at the rate in force when it was sold (D-108).
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    vat_rate_bp: Mapped[int] = mapped_column(Integer, nullable=False)
    vat_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    net_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # What Paystack charged for it (D-121), from its verify answer.
    fees_kobo: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="NGN")
    plan_code: Mapped[str | None] = mapped_column(String(64))
    provider: Mapped[str] = mapped_column(String(12), nullable=False, default="paystack")
    provider_id: Mapped[str | None] = mapped_column(String(40))
    channel: Mapped[str | None] = mapped_column(String(20))
    authorization_url: Mapped[str | None] = mapped_column(Text)
    failure: Mapped[str | None] = mapped_column(String(200))
    refund_state: Mapped[str] = mapped_column(String(8), nullable=False, default="none")
    refunded_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    created_at: Mapped[datetime] = now_column()
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    receipt_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PaymentEvent(Base):
    """Each webhook received, once: the body's SHA-256 is the key, so a resent event is
    recognised and does nothing twice."""

    __tablename__ = "payment_events"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    event: Mapped[str] = mapped_column(String(60), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(100), index=True)
    outcome: Mapped[str] = mapped_column(String(40), nullable=False, default="received")
    received_at: Mapped[datetime] = now_column()


class Refund(Base):
    __tablename__ = "refunds"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'processed', 'failed')", name="status"),
        CheckConstraint("amount_kobo > 0", name="amount"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    payment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("payments.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    amount_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    end_access: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="pending")
    provider_id: Mapped[str | None] = mapped_column(String(40), unique=True)
    requested_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Subscription(Base):
    """Premium for one account. `renews` is a Paystack card subscription; otherwise one paid
    period (bank transfer or USSD, which Paystack can't charge again). One live row a user."""

    __tablename__ = "subscriptions"
    __table_args__ = (
        CheckConstraint(_in("status", SUBSCRIPTION_STATUSES), name="status"),
        CheckConstraint(_in("interval", INTERVALS), name="interval"),
        Index(
            "uq_subscriptions_live",
            "user_id",
            unique=True,
            postgresql_where=text(LIVE_SUBSCRIPTION),
        ),
        Index("ix_subscriptions_period_end", "status", "current_period_end"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    interval: Mapped[str] = mapped_column(String(10), nullable=False)
    renews: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(14), nullable=False, default="active")
    price_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    current_period_end: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    grace_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    plan_code: Mapped[str | None] = mapped_column(String(64))
    customer_code: Mapped[str | None] = mapped_column(String(64), index=True)
    provider_code: Mapped[str | None] = mapped_column(String(64), unique=True)
    # The subscription's email token, needed to stop it renewing; encrypted at rest.
    email_token_enc: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = now_column()
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = now_column()
    extras: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)


class BillingPlan(Base):
    """The Paystack plan for one Premium price: made the first time that price is sold."""

    __tablename__ = "billing_plans"

    interval: Mapped[str] = mapped_column(String(10), primary_key=True)
    amount_kobo: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    plan_code: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = now_column()

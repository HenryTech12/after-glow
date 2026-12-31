"""Every email we send or hold (spec 11: email_events), for the daily cap and support."""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk


class EmailEvent(Base):
    __tablename__ = "email_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    template: Mapped[str] = mapped_column(String(40), nullable=False)
    priority: Mapped[str] = mapped_column(String(10), nullable=False)
    # queued -> sent | held (until the next quota day) | failed (gave up after retries) |
    # suppressed (the address is on the suppression list, D-142); after sending, a webhook
    # can mark it bounced or complained.
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="queued")
    provider_message_id: Mapped[str | None] = mapped_column(String(255))
    error: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = now_column()
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EmailSuppression(Base):
    """An address we must not email (D-142): it hard-bounced, was invalid or blocked, its owner
    marked our email as spam, or it soft-bounced too often. Keyed by a keyed hash of the
    normalised address, never the address itself, so the list holds no readable addresses and
    can outlive the account (a bounced address stays unmailable)."""

    __tablename__ = "email_suppressions"

    id: Mapped[uuid.UUID] = uuid_pk()
    address_hash: Mapped[bytes] = mapped_column(LargeBinary(32), unique=True, nullable=False)
    # hard_bounce | invalid | blocked | spam | soft_bounce (only once suppressed is true)
    reason: Mapped[str] = mapped_column(String(12), nullable=False)
    suppressed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Soft bounces within the current window; SOFT_BOUNCE_LIMIT of them suppress the address.
    soft_bounces: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()


class EmailDigestItem(Base):
    """A notice waiting for the person's daily digest email (D-143). One row per key while
    unsent: repeats (more posts in the same group) raise its count instead of adding rows."""

    __tablename__ = "email_digest_items"
    __table_args__ = (
        Index(
            "uq_email_digest_items_pending",
            "user_id",
            "key",
            unique=True,
            postgresql_where=text("sent_at IS NULL"),
        ),
        Index("ix_email_digest_items_user_pending", "user_id", "sent_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    category: Mapped[str] = mapped_column(String(20), nullable=False)
    key: Mapped[str] = mapped_column(String(96), nullable=False)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    body: Mapped[str] = mapped_column(String(200), nullable=False)
    href: Mapped[str] = mapped_column(String(200), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

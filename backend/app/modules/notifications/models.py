"""In-app notifications (spec 8.14): the bell panel and the notification centre."""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

KINDS = (
    "party_invite",
    "party_request",
    "party_reminder",
    "party_live",
    "party_cancelled",
    "new_episode",
    "mention",
    "reply",
    "request_arrived",
    "producer_approved",
    "producer_declined",
)


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        # One notice per event per person: retries and repeated ticks do not duplicate it.
        UniqueConstraint("user_id", "key"),
        CheckConstraint(
            "kind IN (" + ", ".join(f"'{k}'" for k in KINDS) + ")",
            name="kind",
        ),
        Index("ix_notifications_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    key: Mapped[str] = mapped_column(String(96), nullable=False)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    body: Mapped[str] = mapped_column(String(200), nullable=False)
    href: Mapped[str] = mapped_column(String(200), nullable=False)
    party_id: Mapped[str | None] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE")
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()

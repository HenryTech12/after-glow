"""In-app notifications (spec 8.14): the bell panel and the notification centre."""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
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
    # Grouped (D-146): one notice per group while unread, its count rising with each post.
    "group_posts",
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
    # How many events this notice stands for (grouped notices: "5 new posts in …").
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()


class PushSubscription(Base):
    """A browser's web push subscription (D-145), made only after the person turned push on.
    The endpoint is a capability URL on the browser's push service; the keys encrypt what we
    send so only that browser can read it."""

    __tablename__ = "push_subscriptions"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The profile that turned push on: its data mode decides Data Saver (D-145).
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    endpoint: Mapped[str] = mapped_column(String(1000), unique=True, nullable=False)
    p256dh_key: Mapped[str] = mapped_column(String(200), nullable=False)
    auth_secret: Mapped[str] = mapped_column(String(64), nullable=False)
    label: Mapped[str] = mapped_column(String(64), nullable=False)
    # Push even while the profile is in Data Saver: only when the person ticked it.
    data_saver_ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    failures: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = now_column()
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

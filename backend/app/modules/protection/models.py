"""Producer trust (P4, D-122 to D-127).

- `watermark_codes`: the code a player drew over one playback session, and who and what it
  stood for (D-122). Kept `WATERMARK_RETENTION_DAYS`, apart from the session row, so a code
  still traces after the session is gone.
- `title_protection`: a producer's choice to watermark a title outside its premiere too.
- `premiere_blocks`: accounts barred from premieres (D-123).
- `takedown_cases`, `takedown_events` and `piracy_reports`: one case per pirated copy (a title
  and a URL), its history, and the viewer reports that pointed to it (D-124).
- `monitor_hits` and `monitor_state`: suspected copies the daily YouTube search found, for
  review, and when each title was last searched (D-126).
- `restriction_appeals`: one per restriction from a leak trace. The email carries a single-use
  link (only its hash is stored); the holder's appeal waits for an admin decision (D-128).
"""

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
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

PLATFORMS = ("youtube", "telegram", "facebook", "tiktok", "website")
CASE_STATUSES = ("new", "reviewing", "notice_sent", "removed", "rejected", "dismissed")
CLOSED_STATUSES = ("removed", "rejected", "dismissed")
CASE_SOURCES = ("viewer", "producer", "monitor", "staff")
EVENT_KINDS = ("opened", "reported", "status", "note", "notice")
HIT_STATUSES = ("new", "dismissed", "case_opened")
WATERMARK_REASONS = ("premiere", "producer")
APPEAL_STATUSES = ("invited", "open", "upheld", "overturned", "expired")
APPEAL_OUTCOMES = ("upheld", "overturned")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


class WatermarkCode(Base):
    __tablename__ = "watermark_codes"
    __table_args__ = (CheckConstraint(_in("reason", WATERMARK_REASONS), name="reason"),)

    # Eight characters from an alphabet without 0/O/1/I/L, shown as XXXX-XXXX. Random: it says
    # nothing about the viewer by itself.
    code: Mapped[str] = mapped_column(String(8), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    profile_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    episode_id: Mapped[str | None] = mapped_column(String(96))
    reason: Mapped[str] = mapped_column(String(10), nullable=False)
    device: Mapped[str] = mapped_column(String(80), nullable=False, default="")
    territory: Mapped[str] = mapped_column(String(2), nullable=False)
    network_hash: Mapped[str | None] = mapped_column(String(16))
    party_id: Mapped[str | None] = mapped_column(String(40))
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class TitleProtection(Base):
    __tablename__ = "title_protection"

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    watermark_always: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = now_column()


class PremiereBlock(Base):
    __tablename__ = "premiere_blocks"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    reason: Mapped[str] = mapped_column(String(300), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()


class TakedownCase(Base):
    __tablename__ = "takedown_cases"
    __table_args__ = (
        CheckConstraint(_in("platform", PLATFORMS), name="platform"),
        CheckConstraint(_in("status", CASE_STATUSES), name="status"),
        CheckConstraint(_in("source", CASE_SOURCES), name="source"),
        UniqueConstraint("title_id", "url_key", name="uq_takedown_cases_title_url"),
        Index("ix_takedown_cases_status_updated", "status", "updated_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    platform: Mapped[str] = mapped_column(String(10), nullable=False)
    url: Mapped[str] = mapped_column(String(2000), nullable=False)
    # SHA-256 of the normalised URL: the same copy reported twice is one case.
    url_key: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="new")
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    reports: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    requested_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()
    notice_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TakedownEvent(Base):
    __tablename__ = "takedown_events"
    __table_args__ = (CheckConstraint(_in("kind", EVENT_KINDS), name="kind"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("takedown_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str | None] = mapped_column(String(12))
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    at: Mapped[datetime] = now_column()


class PiracyReport(Base):
    __tablename__ = "piracy_reports"

    id: Mapped[uuid.UUID] = uuid_pk()
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("takedown_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    reporter_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    note: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    created_at: Mapped[datetime] = now_column()


class MonitorHit(Base):
    __tablename__ = "monitor_hits"
    __table_args__ = (
        CheckConstraint(_in("status", HIT_STATUSES), name="status"),
        UniqueConstraint("title_id", "video_id", name="uq_monitor_hits_title_video"),
        Index("ix_monitor_hits_status_found", "status", "found_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    video_id: Mapped[str] = mapped_column(String(20), nullable=False)
    url: Mapped[str] = mapped_column(String(200), nullable=False)
    video_title: Mapped[str] = mapped_column(String(300), nullable=False)
    channel_id: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    channel_title: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_sec: Mapped[int | None] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="new")
    case_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("takedown_cases.id", ondelete="SET NULL")
    )
    found_at: Mapped[datetime] = now_column()
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MonitorState(Base):
    __tablename__ = "monitor_state"

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    last_searched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class RestrictionAppeal(Base):
    __tablename__ = "restriction_appeals"
    __table_args__ = (
        CheckConstraint(_in("status", APPEAL_STATUSES), name="status"),
        Index("ix_restriction_appeals_status_created", "status", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="invited")
    # What was done and why, as the holder was told: kept so the decision is made on it.
    reason: Mapped[str] = mapped_column(String(300), nullable=False)
    suspended: Mapped[bool] = mapped_column(Boolean, nullable=False)
    premieres: Mapped[bool] = mapped_column(Boolean, nullable=False)
    code: Mapped[str | None] = mapped_column(String(16))
    message: Mapped[str | None] = mapped_column(Text)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decision_note: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()

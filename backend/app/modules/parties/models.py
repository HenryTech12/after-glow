"""Watch parties (spec 8.9, D-080): private rooms where every member streams the film from the
CDN under their own playback authorisation, kept in step by the host's playback state.

Membership is per profile (who is watching), invites are per account (who is asked).
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    PrimaryKeyConstraint,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column


class Party(Base):
    __tablename__ = "parties"
    __table_args__ = (
        CheckConstraint("max_members BETWEEN 2 AND 50", name="max_members"),
        CheckConstraint("video_slots BETWEEN 0 AND 25", name="video_slots"),
        Index("ix_parties_starts_at", "starts_at"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    episode_id: Mapped[str | None] = mapped_column(
        String(96), ForeignKey("episodes.id", ondelete="SET NULL")
    )
    host_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    host_profile_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # When it must be over at the latest: start + runtime + a grace period.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set once the "party is live" notice went out, so it goes out once.
    live_notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    locked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    approve_code_joins: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    shared_control: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    max_members: Mapped[int] = mapped_column(Integer, nullable=False)
    video_slots: Mapped[int] = mapped_column(Integer, nullable=False)
    # The host's playback: where the film was, whether it was playing, and when (server time).
    position_sec: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    playing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    playback_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Written when the party ends: attendees, top reactions, highlights, peak moment.
    recap: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Extensions (food ordering, ticketed premieres) keep their own settings here, by name.
    extensions: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = now_column()


class PartyCode(Base):
    """A join code. Stored as a keyed hash (looked up) and sealed (shown to the host only)."""

    __tablename__ = "party_codes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False, index=True
    )
    code_hash: Mapped[bytes] = mapped_column(LargeBinary(32), nullable=False, unique=True)
    code_sealed: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = now_column()
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PartyMember(Base):
    """A profile in a party. `pending` waits for the host to approve a code join."""

    __tablename__ = "party_members"
    __table_args__ = (
        PrimaryKeyConstraint("party_id", "profile_id"),
        CheckConstraint("status IN ('joined', 'pending', 'left', 'removed')", name="status"),
        CheckConstraint("role IN ('host', 'member')", name="role"),
        CheckConstraint("via IN ('host', 'invite', 'code')", name="via"),
        Index("ix_party_members_user", "user_id", "status"),
    )

    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False
    )
    profile_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    role: Mapped[str] = mapped_column(String(8), nullable=False)
    status: Mapped[str] = mapped_column(String(8), nullable=False)
    via: Mapped[str] = mapped_column(String(8), nullable=False)
    muted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    joined_at: Mapped[datetime] = now_column()
    left_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PartyInvite(Base):
    """An invite to an account: a person picked from past party-mates, the host's own
    household, or an email address. An address with no account (or whose owner does not take
    invites from the host) gets nothing; the host sees the same masked entry either way."""

    __tablename__ = "party_invites"
    __table_args__ = (
        UniqueConstraint("party_id", "email_hash"),
        CheckConstraint(
            "status IN ('pending', 'request', 'accepted', 'declined', 'lapsed')", name="status"
        ),
        Index("ix_party_invites_user", "user_id", "status"),
        Index(
            "uq_party_invites_party_user",
            "party_id",
            "user_id",
            unique=True,
            postgresql_where=text("user_id IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False
    )
    # None when the address matched nobody who may be invited.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE")
    )
    email_hash: Mapped[bytes | None] = mapped_column(LargeBinary(32))
    # What the host sees: the person's name, or the masked address they typed.
    label: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="pending")
    invited_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()


class PartyReminder(Base):
    """Remind me: a notice 10 minutes before the start (in-app, and push/email per settings)."""

    __tablename__ = "party_reminders"
    __table_args__ = (PrimaryKeyConstraint("party_id", "user_id"),)

    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()


class PartyMessage(Base):
    __tablename__ = "party_messages"
    __table_args__ = (
        CheckConstraint("kind IN ('chat', 'system')", name="kind"),
        # held: hidden by reports until a moderator looks (D-084); hidden: by the host, the
        # author or a moderator.
        CheckConstraint("status IN ('visible', 'held', 'hidden')", name="status"),
        Index("ix_party_messages_party_created", "party_id", "created_at"),
        Index("ix_party_messages_user_created", "user_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    author_name: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    author_avatar: Mapped[str] = mapped_column(String(10), nullable=False, default="")
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    body: Mapped[str] = mapped_column(String(500), nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    reply_to_id: Mapped[str | None] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="visible")
    reports: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    moderated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()


class PartyMessageReport(Base):
    __tablename__ = "party_message_reports"
    __table_args__ = (
        PrimaryKeyConstraint("message_id", "reporter_id"),
        Index(
            "ix_party_message_reports_open",
            "message_id",
            postgresql_where=text("resolved_at IS NULL"),
        ),
    )

    message_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("party_messages.id", ondelete="CASCADE"), nullable=False
    )
    reporter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    reason: Mapped[str] = mapped_column(String(16), nullable=False)
    note: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    created_at: Mapped[datetime] = now_column()
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolution: Mapped[str | None] = mapped_column(String(16))

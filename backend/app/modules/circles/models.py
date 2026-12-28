"""Movie Circles (spec 8.8, D-077): comments pinned to a moment in a film, their likes and
reports, reactions binned by movie time, blocks between users and moderators' circle bans."""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    PrimaryKeyConstraint,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk


class CircleComment(Base):
    __tablename__ = "circle_comments"
    __table_args__ = (
        # The spoiler-safe window: one title (and episode), one thread, ordered by movie time.
        Index("ix_circle_comments_window", "title_id", "episode_key", "thread", "movie_time_sec"),
        Index("ix_circle_comments_user_created", "user_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    episode_id: Mapped[str | None] = mapped_column(
        String(96), ForeignKey("episodes.id", ondelete="CASCADE")
    )
    # The episode id, or "" for the film itself: one index serves both.
    episode_key: Mapped[str] = mapped_column(String(96), nullable=False, default="")
    thread: Mapped[str] = mapped_column(String(16), nullable=False)
    movie_time_sec: Mapped[float] = mapped_column(Float, nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    # The profile's name and avatar when posted (public comments show them).
    author_name: Mapped[str] = mapped_column(String(40), nullable=False)
    author_avatar: Mapped[str] = mapped_column(String(10), nullable=False)
    visibility: Mapped[str] = mapped_column(String(10), nullable=False)
    body: Mapped[str] = mapped_column(String(400), nullable=False)
    # Normalised text, for the duplicate check.
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    spoiler: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    likes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # visible; held (reported enough to wait for a moderator); hidden (by a moderator).
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="visible")
    reports: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    moderated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()


class CircleLike(Base):
    __tablename__ = "circle_likes"
    __table_args__ = (PrimaryKeyConstraint("comment_id", "user_id"),)

    comment_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("circle_comments.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = now_column()


class CircleReport(Base):
    __tablename__ = "circle_reports"
    __table_args__ = (
        UniqueConstraint("comment_id", "reporter_id"),
        Index(
            "ix_circle_reports_open",
            "created_at",
            postgresql_where=text("resolved_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    comment_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("circle_comments.id", ondelete="CASCADE"), nullable=False
    )
    reporter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    reason: Mapped[str] = mapped_column(String(16), nullable=False)
    note: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    created_at: Mapped[datetime] = now_column()
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolution: Mapped[str | None] = mapped_column(String(16))


class ReactionBin(Base):
    """Reactions per 10 seconds of a film, by emoji: the heat bar and its peaks."""

    __tablename__ = "reaction_bins"
    __table_args__ = (PrimaryKeyConstraint("title_id", "episode_key", "bin", "emoji"),)

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    episode_key: Mapped[str] = mapped_column(String(96), nullable=False)
    bin: Mapped[int] = mapped_column(Integer, nullable=False)
    emoji: Mapped[str] = mapped_column(String(8), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False)


class ReactionHour(Base):
    """The same reactions, also counted per hour (D-091), so the producer dashboard's top scenes
    follow its period. The heat bar keeps reading the all-time bins."""

    __tablename__ = "reaction_hours"
    __table_args__ = (
        PrimaryKeyConstraint("title_id", "episode_key", "bin", "emoji", "hour"),
        Index("ix_reaction_hours_title_hour", "title_id", "hour"),
    )

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    episode_key: Mapped[str] = mapped_column(String(96), nullable=False)
    bin: Mapped[int] = mapped_column(Integer, nullable=False)
    emoji: Mapped[str] = mapped_column(String(8), nullable=False)
    # The start of the hour (UTC) the reactions came in.
    hour: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False)


class UserBlock(Base):
    """A viewer no longer sees anything the blocked user writes (spec 8.10, 8.8)."""

    __tablename__ = "user_blocks"
    __table_args__ = (PrimaryKeyConstraint("blocker_id", "blocked_id"),)

    blocker_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    blocked_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # How the blocker knew them: the name on the comment, or "Anonymous viewer" for an
    # anonymous one (the list never says who an anonymous author is).
    label: Mapped[str] = mapped_column(String(40), nullable=False)
    created_at: Mapped[datetime] = now_column()


class CircleBan(Base):
    """A moderator's ban from writing in circles (comments and reactions), until a time."""

    __tablename__ = "circle_bans"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reason: Mapped[str] = mapped_column(String(200), nullable=False)
    banned_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()


class BlockedWord(Base):
    """A word or phrase circle comments may not contain, managed by moderators in Studio
    (D-077). Stored normalised (filters.normalise). Merged with the built-in list and
    CIRCLE_BLOCKED_WORDS; `starter` marks the list seeded with the table."""

    __tablename__ = "circle_blocked_words"
    __table_args__ = (CheckConstraint("kind IN ('word', 'phrase')", name="kind"),)

    word: Mapped[str] = mapped_column(String(60), primary_key=True)
    # "word": matched as a whole word; "phrase" (has a space): matched anywhere in the text.
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    language: Mapped[str] = mapped_column(String(8), nullable=False, default="")
    starter: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    added_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()

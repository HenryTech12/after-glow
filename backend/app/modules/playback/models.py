"""One row per playback session (spec 8.7, D-075): who played what, on which cut, and how it
went for them (quality of experience), for the Studio dashboard and for the stream limit's
record. Viewing history stays private: these rows are read only in aggregate by staff."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column


class PlaybackSession(Base):
    __tablename__ = "playback_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    # SHA-256 of the session's key: heartbeats and QoE batches must present the key itself,
    # which only the player that started the session holds (guests have no account to check).
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE")
    )
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL")
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    asset_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("media_assets.id", ondelete="CASCADE"), nullable=False
    )
    # The episode playing, for series (D-079); heartbeats check it is still released.
    episode_id: Mapped[str | None] = mapped_column(String(96))
    territory: Mapped[str] = mapped_column(String(2), nullable=False)
    device: Mapped[str] = mapped_column(String(80), nullable=False, default="")
    # Payout checks (D-115): a keyed hash of the client's network (/24 or /48), never the IP,
    # and whether the user agent says automated or headless.
    network_hash: Mapped[str | None] = mapped_column(String(16))
    automated: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    started_at: Mapped[datetime] = now_column()
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # "ended" (the player said so), "refused" (re-authorisation failed), "stale" (went quiet)
    end_reason: Mapped[str | None] = mapped_column(String(10))

    # Quality of experience, summed from the player's batches (D-075).
    qoe_seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    codec: Mapped[str | None] = mapped_column(String(8))
    startup_ms: Mapped[int | None] = mapped_column(Integer)
    start_height: Mapped[int | None] = mapped_column(SmallInteger)
    max_height: Mapped[int | None] = mapped_column(SmallInteger)
    played_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    rebuffer_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    rebuffer_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Sum of (bitrate x seconds played at it): average bitrate = bits / played_seconds.
    bits_played: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    error_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Qualified watch time (D-090): seconds of play the server accepted, counted only on beats
    # that re-authorised the stream and never more than the time since the last beat, so paused
    # and scrubbed time add nothing. The session qualifies (a view) once this reaches
    # threshold_seconds: 2 minutes, or 10% of a film shorter than 20 minutes.
    credited_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=0, server_default=text("0")
    )
    threshold_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=120, server_default=text("120")
    )
    qualified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Retention (D-091): bit i is set once credited play covered the i-th twentieth of the cut
    # (duration_sec), so a seek past a scene never marks it watched.
    duration_sec: Mapped[float | None] = mapped_column(Float)
    watched_mask: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    # Where it was watched (D-091): the CDN's city header, if configured; the country is
    # `territory`. Shown to producers only in aggregate, small cities grouped.
    city: Mapped[str | None] = mapped_column(String(80))
    # The first errors only, [{at, code, fatal}], so one bad session cannot grow without bound.
    errors: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )

    __table_args__ = (
        Index("ix_playback_sessions_title_started", "title_id", "started_at"),
        Index("ix_playback_sessions_user_started", "user_id", "started_at"),
        Index(
            "ix_playback_sessions_qualified_at",
            "qualified_at",
            postgresql_where=text("qualified_at IS NOT NULL"),
        ),
    )

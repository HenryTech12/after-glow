"""Subtitle tracks (spec 7.4, 11; D-073): one per audio track transcribed at ingest ("auto"),
and one per language a creator uploads ("upload"). An auto track stays a draft, which viewers
never see, until someone reviews it in Studio; uploads are ready at once."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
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
from app.core.models import now_column

TRACK_ORIGINS = ("auto", "upload")
# queued → running → draft → ready (reviewed) for auto tracks; failed and skipped (a language
# the engine does not know) end a run; uploads are ready.
TRACK_STATUSES = ("queued", "running", "draft", "ready", "failed", "skipped")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class SubtitleTrack(Base):
    __tablename__ = "subtitle_tracks"
    __table_args__ = (
        CheckConstraint(_in("origin", TRACK_ORIGINS), name="origin"),
        CheckConstraint(_in("status", TRACK_STATUSES), name="status"),
        CheckConstraint("progress BETWEEN 0 AND 1", name="progress"),
        CheckConstraint("(origin = 'auto') = (audio_order IS NOT NULL)", name="audio_order"),
        # One auto track per audio track of a cut, one upload per language.
        Index(
            "uq_subtitle_tracks_auto",
            "asset_id",
            "audio_order",
            unique=True,
            postgresql_where=text("origin = 'auto'"),
        ),
        Index(
            "uq_subtitle_tracks_upload",
            "asset_id",
            "language",
            unique=True,
            postgresql_where=text("origin = 'upload'"),
        ),
        Index("ix_subtitle_tracks_title", "title_id"),
        Index("ix_subtitle_tracks_status_updated", "status", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    # The cut the timings belong to.
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("media_assets.id", ondelete="CASCADE"), nullable=False
    )
    origin: Mapped[str] = mapped_column(String(8), nullable=False)
    audio_order: Mapped[int | None] = mapped_column(SmallInteger)
    # BCP 47: the audio track's own language (an "und" track takes the detected one).
    language: Mapped[str] = mapped_column(String(16), nullable=False)
    label: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(8), nullable=False)
    progress: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    # [[start, end, text], …] in seconds; the WebVTT file is made from these.
    cues: Mapped[list[Any] | None] = mapped_column(JSONB)
    cue_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Bumped by every change to the cues: a save must name the version it changes.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # The WebVTT file in media storage once the track is ready (immutable: one per version).
    vtt_key: Mapped[str | None] = mapped_column(String(300))
    engine: Mapped[str | None] = mapped_column(String(96))
    language_probability: Mapped[float | None] = mapped_column(Float)
    error: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()

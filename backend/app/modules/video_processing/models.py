"""Renditions (spec 11, D-071): one row per thing the encoder makes for a processing job, so
progress is per rendition and a crashed or failed run redoes only what is not done."""

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column

RENDITION_STAGES = ("h264", "av1")
RENDITION_KINDS = ("posters", "audio", "video")
RENDITION_STATUSES = ("pending", "running", "done", "failed")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class Rendition(Base):
    __tablename__ = "renditions"
    __table_args__ = (
        CheckConstraint(_in("stage", RENDITION_STAGES), name="stage"),
        CheckConstraint(_in("kind", RENDITION_KINDS), name="kind"),
        CheckConstraint(_in("status", RENDITION_STATUSES), name="status"),
        CheckConstraint("progress BETWEEN 0 AND 1", name="progress"),
        UniqueConstraint("job_id", "name", name="uq_renditions_job_name"),
        Index("ix_renditions_job_stage_position", "job_id", "stage", "position"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    job_id: Mapped[str] = mapped_column(
        ForeignKey("processing_jobs.id", ondelete="CASCADE"), nullable=False
    )
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("media_assets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage: Mapped[str] = mapped_column(String(8), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    # posters, audio_0, h264_720p, av1_240p, …: also its folder under the asset's media prefix.
    name: Mapped[str] = mapped_column(String(24), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    codec: Mapped[str] = mapped_column(String(8), nullable=False)
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="pending")
    progress: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    language: Mapped[str | None] = mapped_column(String(8))
    label: Mapped[str | None] = mapped_column(String(48))
    # Measured once done: every file stored, average and costliest-segment bitrate.
    bytes: Mapped[int | None] = mapped_column(BigInteger)
    avg_kbps: Mapped[int | None] = mapped_column(Integer)
    peak_kbps: Mapped[int | None] = mapped_column(Integer)
    segments: Mapped[int | None] = mapped_column(Integer)
    duration_sec: Mapped[float | None] = mapped_column(Float)
    # The RFC 6381 codec string for the master playlist (avc1.64001f, av01.0.05M.08, …).
    codec_string: Mapped[str | None] = mapped_column(String(32))
    encode_seconds: Mapped[float | None] = mapped_column(Float)
    error: Mapped[str | None] = mapped_column(Text)
    # The plan (rung, fps, keyframe interval, CRF, cap) and kind-specific results (audio
    # loudness and both bitrates, poster keys, sprite sheets).
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = now_column()
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

"""Studio uploads and processing jobs (spec 8.16, D-070).

An upload session is one browser upload of one source video for one title, straight to the
private uploads bucket as an S3 multipart upload. It records the uploader's rights declaration,
linked to the title's licence record and with a snapshot of that record as it stood. Completing
it makes a media asset (the stored source file) and a processing job, which checks the file in
the sandbox and then waits for the encoder (Increment 7).
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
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

UPLOAD_STATUSES = ("open", "completed", "aborted", "expired")
RIGHTS_BASES = ("owner", "licensed")
ASSET_STATUSES = ("checking", "ready", "rejected")
# Stages in order. `waiting`: checked and queued for the encoder; `h264`: the H.264 ladder,
# audio and extras (the title plays once it is done); `av1`: the AV1 ladder, on the low-priority
# queue; `subtitles` is kept for the auto-subtitle stage, not yet run by the live pipeline.
# Auto subtitles run beside the job, not as a stage of it (D-073).
JOB_STAGES = ("probe", "waiting", "h264", "av1", "ready", "failed")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class UploadSession(Base):
    __tablename__ = "upload_sessions"
    __table_args__ = (
        CheckConstraint(_in("status", UPLOAD_STATUSES), name="status"),
        CheckConstraint(_in("rights_basis", RIGHTS_BASES), name="rights_basis"),
        CheckConstraint("size > 0", name="size"),
        Index("ix_upload_sessions_user_status", "user_id", "status"),
        Index("ix_upload_sessions_title_status", "title_id", "status"),
        Index("ix_upload_sessions_expires_at", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    # Set when the upload is an episode's cut (D-079); else the title's own.
    episode_id: Mapped[str | None] = mapped_column(
        ForeignKey("episodes.id", ondelete="CASCADE"), index=True
    )
    # Kept with the title if the uploader's account is erased.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open")
    filename: Mapped[str] = mapped_column(String(200), nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    content_type: Mapped[str] = mapped_column(String(40), nullable=False)
    # What the browser read from the file before uploading (checked again in the sandbox).
    duration_sec: Mapped[float] = mapped_column(Float, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    part_size: Mapped[int] = mapped_column(Integer, nullable=False)
    part_count: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    storage_key: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    storage_upload_id: Mapped[str] = mapped_column(String(300), nullable=False)
    # The uploader's declaration (a required checkbox): they own the work, or hold a licence
    # for it. Linked to the title's licence record, with what that record said at the time.
    rights_basis: Mapped[str] = mapped_column(String(10), nullable=False)
    rights_confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    licence_title_id: Mapped[str] = mapped_column(
        ForeignKey("licences.title_id", ondelete="CASCADE"), nullable=False
    )
    licence_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    idempotency_key: Mapped[str | None] = mapped_column(String(128))
    job_id: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = now_column()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MediaAsset(Base):
    """A stored source video. Counts towards its uploader's storage quota until removed."""

    __tablename__ = "media_assets"
    __table_args__ = (
        CheckConstraint(_in("status", ASSET_STATUSES), name="status"),
        CheckConstraint(_in("rights_basis", RIGHTS_BASES), name="rights_basis"),
        Index("ix_media_assets_title_id", "title_id"),
        Index("ix_media_assets_uploaded_by", "uploaded_by"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    upload_id: Mapped[str] = mapped_column(
        ForeignKey("upload_sessions.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    episode_id: Mapped[str | None] = mapped_column(
        ForeignKey("episodes.id", ondelete="CASCADE"), index=True
    )
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    bucket: Mapped[str] = mapped_column(String(100), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    filename: Mapped[str] = mapped_column(String(200), nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    content_type: Mapped[str] = mapped_column(String(40), nullable=False)
    # Hex SHA-256 over the parts' SHA-256s (the composite checksum storage verified).
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="checking")
    # From the sandbox's ffprobe once checked; the browser's values until then.
    duration_sec: Mapped[float] = mapped_column(Float, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    probe: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    rights_basis: Mapped[str] = mapped_column(String(10), nullable=False)
    licence_title_id: Mapped[str] = mapped_column(
        ForeignKey("licences.title_id", ondelete="CASCADE"), nullable=False
    )
    # The encoded output (D-071), in the private media bucket under media_prefix: master.m3u8,
    # one folder per rendition, posters and the scrub-preview sprite.
    media_prefix: Mapped[str | None] = mapped_column(String(200))
    # Set when the master playlist first lists the H.264 ladder (the title can play).
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # {"posters": [key, …], "thumbnails": key of the WebVTT, "sprite": {interval, width, …}}
    extras: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = now_column()


class ProcessingJob(Base):
    __tablename__ = "processing_jobs"
    __table_args__ = (
        CheckConstraint(_in("stage", JOB_STAGES), name="stage"),
        CheckConstraint("progress BETWEEN 0 AND 1", name="progress"),
        Index("ix_processing_jobs_title_created", "title_id", "created_at"),
        Index("ix_processing_jobs_stage", "stage"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("media_assets.id", ondelete="CASCADE"), nullable=False
    )
    stage: Mapped[str] = mapped_column(String(10), nullable=False, default="probe")
    progress: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    # The planned per-title ladder: [{codec, height, crf, maxrate_kbps}].
    ladder: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    error: Mapped[str | None] = mapped_column(Text)
    # The stage that failed (a retry starts it again).
    failed_stage: Mapped[str | None] = mapped_column(String(10))
    attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()

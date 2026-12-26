"""Subtitle tracks: auto drafts transcribed at ingest and creator uploads, with their cues,
review state and the WebVTT file once ready (D-073).

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "subtitle_tracks",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("asset_id", sa.String(length=32), nullable=False),
        sa.Column("origin", sa.String(length=8), nullable=False),
        sa.Column("audio_order", sa.SmallInteger(), nullable=True),
        sa.Column("language", sa.String(length=16), nullable=False),
        sa.Column("label", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("progress", sa.Float(), nullable=False),
        sa.Column("attempts", sa.SmallInteger(), nullable=False),
        sa.Column("cues", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("cue_count", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("vtt_key", sa.String(length=300), nullable=True),
        sa.Column("engine", sa.String(length=96), nullable=True),
        sa.Column("language_probability", sa.Float(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column("reviewed_by", sa.UUID(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(origin = 'auto') = (audio_order IS NOT NULL)",
            name=op.f("ck_subtitle_tracks_audio_order"),
        ),
        sa.CheckConstraint("origin IN ('auto', 'upload')", name=op.f("ck_subtitle_tracks_origin")),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'draft', 'ready', 'failed', 'skipped')",
            name=op.f("ck_subtitle_tracks_status"),
        ),
        sa.CheckConstraint("progress BETWEEN 0 AND 1", name=op.f("ck_subtitle_tracks_progress")),
        sa.ForeignKeyConstraint(
            ["asset_id"],
            ["media_assets.id"],
            name=op.f("fk_subtitle_tracks_asset_id_media_assets"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_subtitle_tracks_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["reviewed_by"],
            ["users.id"],
            name=op.f("fk_subtitle_tracks_reviewed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_subtitle_tracks_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_subtitle_tracks")),
    )
    op.create_index(
        "ix_subtitle_tracks_status_updated",
        "subtitle_tracks",
        ["status", "updated_at"],
        unique=False,
    )
    op.create_index("ix_subtitle_tracks_title", "subtitle_tracks", ["title_id"], unique=False)
    op.create_index(
        "uq_subtitle_tracks_auto",
        "subtitle_tracks",
        ["asset_id", "audio_order"],
        unique=True,
        postgresql_where=sa.text("origin = 'auto'"),
    )
    op.create_index(
        "uq_subtitle_tracks_upload",
        "subtitle_tracks",
        ["asset_id", "language"],
        unique=True,
        postgresql_where=sa.text("origin = 'upload'"),
    )

    # Auto subtitles run beside a job, not as a stage of it: the reserved stage goes.
    op.drop_constraint(op.f("ck_processing_jobs_stage"), "processing_jobs", type_="check")
    op.create_check_constraint(
        op.f("ck_processing_jobs_stage"),
        "processing_jobs",
        "stage IN ('probe', 'waiting', 'h264', 'av1', 'ready', 'failed')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_processing_jobs_stage"), "processing_jobs", type_="check")
    op.create_check_constraint(
        op.f("ck_processing_jobs_stage"),
        "processing_jobs",
        "stage IN ('probe', 'waiting', 'h264', 'subtitles', 'av1', 'ready', 'failed')",
    )
    op.drop_index(
        "uq_subtitle_tracks_upload",
        table_name="subtitle_tracks",
        postgresql_where=sa.text("origin = 'upload'"),
    )
    op.drop_index(
        "uq_subtitle_tracks_auto",
        table_name="subtitle_tracks",
        postgresql_where=sa.text("origin = 'auto'"),
    )
    op.drop_index("ix_subtitle_tracks_title", table_name="subtitle_tracks")
    op.drop_index("ix_subtitle_tracks_status_updated", table_name="subtitle_tracks")
    op.drop_table("subtitle_tracks")

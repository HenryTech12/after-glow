"""Studio uploads: upload sessions (with the rights declaration), media assets, processing jobs.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "upload_sessions",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("content_type", sa.String(length=40), nullable=False),
        sa.Column("duration_sec", sa.Float(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("part_size", sa.Integer(), nullable=False),
        sa.Column("part_count", sa.SmallInteger(), nullable=False),
        sa.Column("storage_key", sa.String(length=200), nullable=False),
        sa.Column("storage_upload_id", sa.String(length=300), nullable=False),
        sa.Column("rights_basis", sa.String(length=10), nullable=False),
        sa.Column("rights_confirmed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("licence_title_id", sa.String(length=64), nullable=False),
        sa.Column("licence_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("job_id", sa.String(length=32), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "rights_basis IN ('owner', 'licensed')", name=op.f("ck_upload_sessions_rights_basis")
        ),
        sa.CheckConstraint(
            "status IN ('open', 'completed', 'aborted', 'expired')",
            name=op.f("ck_upload_sessions_status"),
        ),
        sa.CheckConstraint("size > 0", name=op.f("ck_upload_sessions_size")),
        sa.ForeignKeyConstraint(
            ["licence_title_id"],
            ["licences.title_id"],
            name=op.f("fk_upload_sessions_licence_title_id_licences"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_upload_sessions_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_upload_sessions_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_upload_sessions")),
        sa.UniqueConstraint("storage_key", name=op.f("uq_upload_sessions_storage_key")),
    )
    op.create_index(
        "ix_upload_sessions_expires_at", "upload_sessions", ["expires_at"], unique=False
    )
    op.create_index(
        "ix_upload_sessions_title_status", "upload_sessions", ["title_id", "status"], unique=False
    )
    op.create_index(
        "ix_upload_sessions_user_status", "upload_sessions", ["user_id", "status"], unique=False
    )
    op.create_table(
        "media_assets",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("upload_id", sa.String(length=32), nullable=False),
        sa.Column("uploaded_by", sa.UUID(), nullable=True),
        sa.Column("bucket", sa.String(length=100), nullable=False),
        sa.Column("storage_key", sa.String(length=200), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("content_type", sa.String(length=40), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("duration_sec", sa.Float(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("probe", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("rights_basis", sa.String(length=10), nullable=False),
        sa.Column("licence_title_id", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "rights_basis IN ('owner', 'licensed')", name=op.f("ck_media_assets_rights_basis")
        ),
        sa.CheckConstraint(
            "status IN ('checking', 'ready', 'rejected')", name=op.f("ck_media_assets_status")
        ),
        sa.ForeignKeyConstraint(
            ["licence_title_id"],
            ["licences.title_id"],
            name=op.f("fk_media_assets_licence_title_id_licences"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_media_assets_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["upload_id"],
            ["upload_sessions.id"],
            name=op.f("fk_media_assets_upload_id_upload_sessions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"],
            ["users.id"],
            name=op.f("fk_media_assets_uploaded_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_media_assets")),
        sa.UniqueConstraint("storage_key", name=op.f("uq_media_assets_storage_key")),
        sa.UniqueConstraint("upload_id", name=op.f("uq_media_assets_upload_id")),
    )
    op.create_index("ix_media_assets_title_id", "media_assets", ["title_id"], unique=False)
    op.create_index("ix_media_assets_uploaded_by", "media_assets", ["uploaded_by"], unique=False)
    op.create_table(
        "processing_jobs",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("asset_id", sa.String(length=32), nullable=False),
        sa.Column("stage", sa.String(length=10), nullable=False),
        sa.Column("progress", sa.Float(), nullable=False),
        sa.Column("ladder", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("failed_stage", sa.String(length=10), nullable=True),
        sa.Column("attempts", sa.SmallInteger(), nullable=False),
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
            "stage IN ('probe', 'waiting', 'h264', 'subtitles', 'av1', 'ready', 'failed')",
            name=op.f("ck_processing_jobs_stage"),
        ),
        sa.CheckConstraint("progress BETWEEN 0 AND 1", name=op.f("ck_processing_jobs_progress")),
        sa.ForeignKeyConstraint(
            ["asset_id"],
            ["media_assets.id"],
            name=op.f("fk_processing_jobs_asset_id_media_assets"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_processing_jobs_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_processing_jobs")),
    )
    op.create_index("ix_processing_jobs_stage", "processing_jobs", ["stage"], unique=False)
    op.create_index(
        "ix_processing_jobs_title_created",
        "processing_jobs",
        ["title_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_processing_jobs_title_created", table_name="processing_jobs")
    op.drop_index("ix_processing_jobs_stage", table_name="processing_jobs")
    op.drop_table("processing_jobs")
    op.drop_index("ix_media_assets_uploaded_by", table_name="media_assets")
    op.drop_index("ix_media_assets_title_id", table_name="media_assets")
    op.drop_table("media_assets")
    op.drop_index("ix_upload_sessions_user_status", table_name="upload_sessions")
    op.drop_index("ix_upload_sessions_title_status", table_name="upload_sessions")
    op.drop_index("ix_upload_sessions_expires_at", table_name="upload_sessions")
    op.drop_table("upload_sessions")

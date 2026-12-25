"""Video processing: renditions (per-rendition progress and results), the encoded output on
media assets, and what the encoder measured written back to titles (D-071).

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "renditions",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("job_id", sa.String(length=32), nullable=False),
        sa.Column("asset_id", sa.String(length=32), nullable=False),
        sa.Column("stage", sa.String(length=8), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=24), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("codec", sa.String(length=8), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("progress", sa.Float(), nullable=False),
        sa.Column("attempts", sa.SmallInteger(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("language", sa.String(length=8), nullable=True),
        sa.Column("label", sa.String(length=48), nullable=True),
        sa.Column("bytes", sa.BigInteger(), nullable=True),
        sa.Column("avg_kbps", sa.Integer(), nullable=True),
        sa.Column("peak_kbps", sa.Integer(), nullable=True),
        sa.Column("segments", sa.Integer(), nullable=True),
        sa.Column("duration_sec", sa.Float(), nullable=True),
        sa.Column("codec_string", sa.String(length=32), nullable=True),
        sa.Column("encode_seconds", sa.Float(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("details", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("is_default", sa.Boolean(), nullable=False),
        sa.CheckConstraint(
            "kind IN ('posters', 'audio', 'video')", name=op.f("ck_renditions_kind")
        ),
        sa.CheckConstraint("stage IN ('h264', 'av1')", name=op.f("ck_renditions_stage")),
        sa.CheckConstraint(
            "status IN ('pending', 'running', 'done', 'failed')", name=op.f("ck_renditions_status")
        ),
        sa.CheckConstraint("progress BETWEEN 0 AND 1", name=op.f("ck_renditions_progress")),
        sa.ForeignKeyConstraint(
            ["asset_id"],
            ["media_assets.id"],
            name=op.f("fk_renditions_asset_id_media_assets"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["processing_jobs.id"],
            name=op.f("fk_renditions_job_id_processing_jobs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_renditions")),
        sa.UniqueConstraint("job_id", "name", name="uq_renditions_job_name"),
    )
    op.create_index(op.f("ix_renditions_asset_id"), "renditions", ["asset_id"], unique=False)
    op.create_index(
        "ix_renditions_job_stage_position",
        "renditions",
        ["job_id", "stage", "position"],
        unique=False,
    )
    op.add_column("media_assets", sa.Column("media_prefix", sa.String(length=200), nullable=True))
    op.add_column(
        "media_assets", sa.Column("published_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "media_assets",
        sa.Column(
            "extras",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
    )
    op.add_column("titles", sa.Column("media_asset_id", sa.String(length=32), nullable=True))
    op.add_column("titles", sa.Column("duration_sec", sa.Float(), nullable=True))
    op.add_column("titles", sa.Column("video_width", sa.Integer(), nullable=True))
    op.add_column("titles", sa.Column("video_height", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_titles_media_asset_id_media_assets"),
        "titles",
        "media_assets",
        ["media_asset_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_titles_media_asset_id_media_assets"), "titles", type_="foreignkey")
    op.drop_column("titles", "video_height")
    op.drop_column("titles", "video_width")
    op.drop_column("titles", "duration_sec")
    op.drop_column("titles", "media_asset_id")
    op.drop_column("media_assets", "extras")
    op.drop_column("media_assets", "published_at")
    op.drop_column("media_assets", "media_prefix")
    op.drop_index("ix_renditions_job_stage_position", table_name="renditions")
    op.drop_index(op.f("ix_renditions_asset_id"), table_name="renditions")
    op.drop_table("renditions")

"""Episodes with their own cuts and release times (D-079).

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MARKERS = ("intro_start", "intro_end", "recap_start", "recap_end", "credits_start")


def upgrade() -> None:
    # Episodes already in the catalogue stay listed: they start published.
    op.add_column(
        "episodes",
        sa.Column("status", sa.String(length=10), nullable=False, server_default="published"),
    )
    op.add_column("episodes", sa.Column("publish_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("episodes", sa.Column("media_asset_id", sa.String(length=32), nullable=True))
    op.add_column("episodes", sa.Column("duration_sec", sa.Float(), nullable=True))
    op.add_column(
        "episodes", sa.Column("video_ready_at", sa.DateTime(timezone=True), nullable=True)
    )
    for name in MARKERS:
        op.add_column("episodes", sa.Column(name, sa.Integer(), nullable=True))
    op.create_check_constraint(
        op.f("ck_episodes_status"), "episodes", "status IN ('draft', 'scheduled', 'published')"
    )
    op.create_check_constraint(
        op.f("ck_episodes_scheduled_at"),
        "episodes",
        "status <> 'scheduled' OR publish_at IS NOT NULL",
    )
    op.create_index(
        "ix_episodes_scheduled",
        "episodes",
        ["publish_at"],
        postgresql_where=sa.text("status = 'scheduled'"),
    )
    op.create_foreign_key(
        "fk_episodes_media_asset_id_media_assets",
        "episodes",
        "media_assets",
        ["media_asset_id"],
        ["id"],
        ondelete="SET NULL",
    )
    for table in ("upload_sessions", "media_assets"):
        op.add_column(table, sa.Column("episode_id", sa.String(length=96), nullable=True))
        op.create_foreign_key(
            f"fk_{table}_episode_id_episodes",
            table,
            "episodes",
            ["episode_id"],
            ["id"],
            ondelete="CASCADE",
        )
        op.create_index(f"ix_{table}_episode_id", table, ["episode_id"])
    op.add_column("playback_sessions", sa.Column("episode_id", sa.String(length=96), nullable=True))


def downgrade() -> None:
    op.drop_column("playback_sessions", "episode_id")
    for table in ("media_assets", "upload_sessions"):
        op.drop_index(f"ix_{table}_episode_id", table_name=table)
        op.drop_constraint(f"fk_{table}_episode_id_episodes", table, type_="foreignkey")
        op.drop_column(table, "episode_id")
    op.drop_constraint("fk_episodes_media_asset_id_media_assets", "episodes", type_="foreignkey")
    op.drop_index("ix_episodes_scheduled", table_name="episodes")
    op.drop_constraint(op.f("ck_episodes_scheduled_at"), "episodes", type_="check")
    op.drop_constraint(op.f("ck_episodes_status"), "episodes", type_="check")
    for name in (*reversed(MARKERS), "video_ready_at", "duration_sec", "media_asset_id"):
        op.drop_column("episodes", name)
    op.drop_column("episodes", "publish_at")
    op.drop_column("episodes", "status")

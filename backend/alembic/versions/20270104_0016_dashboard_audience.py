"""Producer dashboard audience (D-091): retention and city on playback sessions, reactions per
hour, and demo audience shapes; demo scenes gain a day.

Revision ID: 0016
Revises: 0015
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _demo_scenes(with_day: bool) -> None:
    columns = [
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("start_sec", sa.Integer(), nullable=False),
    ]
    if with_day:
        columns.append(sa.Column("day", sa.Date(), nullable=False))
    op.create_table(
        "demo_producer_scenes",
        *columns,
        sa.Column("reactions", sa.Integer(), nullable=False),
        sa.Column("emoji", sa.String(length=8), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "title_id", "start_sec", *(["day"] if with_day else [])),
    )


def upgrade() -> None:
    op.add_column("playback_sessions", sa.Column("duration_sec", sa.Float(), nullable=True))
    op.add_column(
        "playback_sessions",
        sa.Column("watched_mask", sa.Integer(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column("playback_sessions", sa.Column("city", sa.String(length=80), nullable=True))
    op.create_table(
        "reaction_hours",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("episode_key", sa.String(length=96), nullable=False),
        sa.Column("bin", sa.Integer(), nullable=False),
        sa.Column("emoji", sa.String(length=8), nullable=False),
        sa.Column("hour", sa.DateTime(timezone=True), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("title_id", "episode_key", "bin", "emoji", "hour"),
    )
    op.create_index("ix_reaction_hours_title_hour", "reaction_hours", ["title_id", "hour"])
    op.create_table(
        "demo_producer_titles",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("completion_rate", sa.Float(), nullable=False),
        sa.Column("retention", postgresql.JSONB(), nullable=False),
        sa.Column("places", postgresql.JSONB(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "title_id"),
    )
    # Demo figures only: re-seed with `seed-demo-dashboard` after upgrading.
    op.drop_table("demo_producer_scenes")
    _demo_scenes(with_day=True)


def downgrade() -> None:
    op.drop_table("demo_producer_scenes")
    _demo_scenes(with_day=False)
    op.drop_table("demo_producer_titles")
    op.drop_index("ix_reaction_hours_title_hour", table_name="reaction_hours")
    op.drop_table("reaction_hours")
    op.drop_column("playback_sessions", "city")
    op.drop_column("playback_sessions", "watched_mask")
    op.drop_column("playback_sessions", "duration_sec")

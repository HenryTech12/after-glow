"""Producer dashboard (D-090): qualified watch time on playback sessions, and demo figures
kept in their own tables.

Revision ID: 0015
Revises: 0014
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "playback_sessions",
        sa.Column("credited_seconds", sa.Float(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column(
        "playback_sessions",
        sa.Column("threshold_seconds", sa.Float(), server_default=sa.text("120"), nullable=False),
    )
    op.add_column(
        "playback_sessions", sa.Column("qualified_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_table(
        "demo_producer_days",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("plays", sa.Integer(), nullable=False),
        sa.Column("views", sa.Integer(), nullable=False),
        sa.Column("watch_seconds", sa.Float(), nullable=False),
        sa.Column("earnings_kobo", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "title_id", "day"),
    )
    op.create_table(
        "demo_producer_scenes",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("start_sec", sa.Integer(), nullable=False),
        sa.Column("reactions", sa.Integer(), nullable=False),
        sa.Column("emoji", sa.String(length=8), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "title_id", "start_sec"),
    )


def downgrade() -> None:
    op.drop_table("demo_producer_scenes")
    op.drop_table("demo_producer_days")
    op.drop_column("playback_sessions", "qualified_at")
    op.drop_column("playback_sessions", "threshold_seconds")
    op.drop_column("playback_sessions", "credited_seconds")

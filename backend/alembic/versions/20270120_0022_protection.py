"""Producer trust (P4, D-122 to D-127): account suspension, session watermark codes, title
protection, premiere blocks, takedown cases, their events and viewer reports, and the YouTube
monitor's hits and state.

Revision ID: 0022
Revises: 0021
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
PLATFORMS = "platform IN ('youtube', 'telegram', 'facebook', 'tiktok', 'website')"


def _now(name: str = "created_at") -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(
        name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
    )


def _user(name: str, *, nullable: bool = True, cascade: bool = False) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(
        name,
        UUID,
        sa.ForeignKey("users.id", ondelete="CASCADE" if cascade else "SET NULL"),
        nullable=nullable,
    )


def _title(primary: bool = False) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(
        "title_id",
        sa.String(64),
        sa.ForeignKey("titles.id", ondelete="CASCADE"),
        nullable=False,
        primary_key=primary,
    )


def upgrade() -> None:
    op.add_column("users", sa.Column("suspended_at", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("suspended_reason", sa.String(300)))

    op.create_table(
        "watermark_codes",
        sa.Column("code", sa.String(8), primary_key=True),
        sa.Column("session_id", sa.String(32), nullable=False, unique=True),
        _user("user_id"),
        sa.Column("profile_id", UUID),
        _title(),
        sa.Column("episode_id", sa.String(96)),
        sa.Column("reason", sa.String(10), nullable=False),
        sa.Column("device", sa.String(80), nullable=False),
        sa.Column("territory", sa.String(2), nullable=False),
        sa.Column("network_hash", sa.String(16)),
        sa.Column("party_id", sa.String(40)),
        _now("issued_at"),
        sa.CheckConstraint("reason IN ('premiere', 'producer')", name="reason"),
    )
    op.create_index("ix_watermark_codes_user_id", "watermark_codes", ["user_id"])
    op.create_index("ix_watermark_codes_title_id", "watermark_codes", ["title_id"])
    op.create_index("ix_watermark_codes_issued_at", "watermark_codes", ["issued_at"])

    op.create_table(
        "title_protection",
        _title(primary=True),
        sa.Column("watermark_always", sa.Boolean(), nullable=False),
        _user("updated_by"),
        _now("updated_at"),
    )
    op.create_table(
        "premiere_blocks",
        sa.Column(
            "user_id",
            UUID,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("reason", sa.String(300), nullable=False),
        _user("created_by"),
        _now(),
    )

    op.create_table(
        "takedown_cases",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        _title(),
        sa.Column("platform", sa.String(10), nullable=False),
        sa.Column("url", sa.String(2000), nullable=False),
        sa.Column("url_key", sa.String(64), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("reports", sa.Integer(), nullable=False),
        _user("requested_by"),
        _now(),
        _now("updated_at"),
        sa.Column("notice_sent_at", sa.DateTime(timezone=True)),
        sa.Column("removed_at", sa.DateTime(timezone=True)),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(PLATFORMS, name="platform"),
        sa.CheckConstraint(
            "status IN ('new', 'reviewing', 'notice_sent', 'removed', 'rejected', 'dismissed')",
            name="status",
        ),
        sa.CheckConstraint("source IN ('viewer', 'producer', 'monitor', 'staff')", name="source"),
        sa.UniqueConstraint("title_id", "url_key", name="uq_takedown_cases_title_url"),
    )
    op.create_index("ix_takedown_cases_title_id", "takedown_cases", ["title_id"])
    op.create_index("ix_takedown_cases_status_updated", "takedown_cases", ["status", "updated_at"])
    op.create_table(
        "takedown_events",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "case_id",
            UUID,
            sa.ForeignKey("takedown_cases.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("status", sa.String(12)),
        sa.Column("note", sa.Text(), nullable=False),
        _user("actor_id"),
        _now("at"),
        sa.CheckConstraint(
            "kind IN ('opened', 'reported', 'status', 'note', 'notice')", name="kind"
        ),
    )
    op.create_index("ix_takedown_events_case_id", "takedown_events", ["case_id"])
    op.create_table(
        "piracy_reports",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "case_id",
            UUID,
            sa.ForeignKey("takedown_cases.id", ondelete="CASCADE"),
            nullable=False,
        ),
        _user("reporter_id"),
        sa.Column("note", sa.String(500), nullable=False),
        _now(),
    )
    op.create_index("ix_piracy_reports_case_id", "piracy_reports", ["case_id"])

    op.create_table(
        "monitor_hits",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        _title(),
        sa.Column("video_id", sa.String(20), nullable=False),
        sa.Column("url", sa.String(200), nullable=False),
        sa.Column("video_title", sa.String(300), nullable=False),
        sa.Column("channel_id", sa.String(40), nullable=False),
        sa.Column("channel_title", sa.String(200), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("duration_sec", sa.Integer()),
        sa.Column("reason", sa.String(200), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("case_id", UUID, sa.ForeignKey("takedown_cases.id", ondelete="SET NULL")),
        _now("found_at"),
        _user("reviewed_by"),
        sa.Column("reviewed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('new', 'dismissed', 'case_opened')", name="status"),
        sa.UniqueConstraint("title_id", "video_id", name="uq_monitor_hits_title_video"),
    )
    op.create_index("ix_monitor_hits_status_found", "monitor_hits", ["status", "found_at"])
    op.create_table(
        "monitor_state",
        _title(primary=True),
        sa.Column("last_searched_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("monitor_state")
    op.drop_table("monitor_hits")
    op.drop_table("piracy_reports")
    op.drop_table("takedown_events")
    op.drop_table("takedown_cases")
    op.drop_table("premiere_blocks")
    op.drop_table("title_protection")
    op.drop_table("watermark_codes")
    op.drop_column("users", "suspended_reason")
    op.drop_column("users", "suspended_at")

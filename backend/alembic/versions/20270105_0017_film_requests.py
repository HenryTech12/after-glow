"""Film requests (D3, D-092): what viewers ask for, and the 'request_arrived' notice.

Revision ID: 0017
Revises: 0016
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_KINDS = (
    "'party_invite', 'party_reminder', 'party_live', 'party_cancelled', 'new_episode', "
    "'mention', 'reply', 'party_request'"
)
NEW_KINDS = OLD_KINDS + ", 'request_arrived'"


def upgrade() -> None:
    op.create_table(
        "film_requests",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("title_text", sa.String(length=120), nullable=False),
        sa.Column("demand_key", sa.String(length=140), nullable=False),
        sa.Column("year", sa.SmallInteger(), nullable=True),
        sa.Column("note", sa.String(length=280), nullable=False),
        sa.Column("territory", sa.String(length=2), nullable=False),
        sa.Column("ceiling", sa.SmallInteger(), nullable=True),
        sa.Column("title_id", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("decline_reason", sa.String(length=200), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("arrived_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("kind IN ('text', 'title')", name=op.f("ck_film_requests_kind")),
        sa.CheckConstraint(
            "status IN ('open', 'linked', 'arrived', 'declined')",
            name=op.f("ck_film_requests_status"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "demand_key"),
    )
    op.create_index("ix_film_requests_demand", "film_requests", ["demand_key", "created_at"])
    op.create_index("ix_film_requests_linked", "film_requests", ["status", "title_id"])
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({NEW_KINDS})")


def downgrade() -> None:
    op.execute("DELETE FROM notifications WHERE kind = 'request_arrived'")
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({OLD_KINDS})")
    op.drop_index("ix_film_requests_linked", table_name="film_requests")
    op.drop_index("ix_film_requests_demand", table_name="film_requests")
    op.drop_table("film_requests")

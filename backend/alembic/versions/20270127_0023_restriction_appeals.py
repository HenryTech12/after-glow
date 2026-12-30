"""Appeals against leak-trace restrictions (D-128).

Revision ID: 0023
Revises: 0022
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)


def _user(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, UUID, sa.ForeignKey("users.id", ondelete="SET NULL"))


def upgrade() -> None:
    op.create_table(
        "restriction_appeals",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("user_id", UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(12), nullable=False, server_default="invited"),
        sa.Column("reason", sa.String(300), nullable=False),
        sa.Column("suspended", sa.Boolean, nullable=False),
        sa.Column("premieres", sa.Boolean, nullable=False),
        sa.Column("code", sa.String(16)),
        sa.Column("message", sa.Text),
        sa.Column("submitted_at", sa.DateTime(timezone=True)),
        _user("decided_by"),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.Column("decision_note", sa.Text),
        _user("created_by"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('invited', 'open', 'upheld', 'overturned', 'expired')", name="status"
        ),
    )
    op.create_index("ix_restriction_appeals_user_id", "restriction_appeals", ["user_id"])
    op.create_index(
        "ix_restriction_appeals_status_created", "restriction_appeals", ["status", "created_at"]
    )


def downgrade() -> None:
    op.drop_table("restriction_appeals")

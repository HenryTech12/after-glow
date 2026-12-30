"""Food ordering with Chowdeck (P5, D-129 to D-133).

Revision ID: 0024
Revises: 0023
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
NOW = sa.text("now()")


def upgrade() -> None:
    op.create_table(
        "food_links",
        sa.Column(
            "user_id",
            UUID,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("access_enc", sa.Text(), nullable=False),
        sa.Column("refresh_enc", sa.Text()),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.Column("scope", sa.String(500), nullable=False, server_default=""),
        sa.Column("linked_at", sa.DateTime(timezone=True), nullable=False, server_default=NOW),
        sa.Column("refreshed_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "food_orders",
        sa.Column("id", UUID, primary_key=True),
        sa.Column(
            "user_id", UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("profile_name", sa.String(60), nullable=False),
        sa.Column("title_id", sa.String(64)),
        sa.Column("party_id", sa.String(24)),
        sa.Column("tell_party", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("announced", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("refs", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("payment", sa.String(8), nullable=False, server_default="pending"),
        sa.Column("status", sa.String(40)),
        sa.Column("delivered", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=NOW),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=NOW),
        sa.CheckConstraint("payment IN ('pending', 'paid', 'failed')", name="payment"),
        sa.CheckConstraint("amount_minor >= 0", name="amount"),
    )
    op.create_index("ix_food_orders_user_created", "food_orders", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_food_orders_user_created", table_name="food_orders")
    op.drop_table("food_orders")
    op.drop_table("food_links")

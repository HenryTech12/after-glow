"""The revenue share offered with a producer's licence (D-105): editors' terms per title, and
the share and effective date each acceptance agreed to.

Revision ID: 0019
Revises: 0018
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "title_revenue_terms",
        sa.Column("title_id", sa.String(64), nullable=False),
        sa.Column("share_bp", sa.Integer(), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=True),
        sa.Column("updated_by", sa.UUID(), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "share_bp BETWEEN 0 AND 10000", name=op.f("ck_title_revenue_terms_share_bp")
        ),
        sa.ForeignKeyConstraint(["title_id"], ["titles.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["updated_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("title_id"),
    )
    # Acceptances made before this were shown no share: they record the default from the day
    # they were accepted, and show as outdated until accepted again with the share in the text.
    op.add_column(
        "licence_acceptances",
        sa.Column("revenue_share_bp", sa.Integer(), server_default="6000", nullable=False),
    )
    op.add_column(
        "licence_acceptances", sa.Column("revenue_effective_from", sa.Date(), nullable=True)
    )
    op.execute(
        "UPDATE licence_acceptances SET revenue_effective_from = (accepted_at AT TIME ZONE 'UTC')::date"
    )
    op.alter_column("licence_acceptances", "revenue_effective_from", nullable=False)
    op.alter_column("licence_acceptances", "revenue_share_bp", server_default=None)
    op.create_check_constraint(
        op.f("ck_licence_acceptances_revenue_share_bp"),
        "licence_acceptances",
        "revenue_share_bp BETWEEN 0 AND 10000",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_licence_acceptances_revenue_share_bp"), "licence_acceptances", type_="check"
    )
    op.drop_column("licence_acceptances", "revenue_effective_from")
    op.drop_column("licence_acceptances", "revenue_share_bp")
    op.drop_table("title_revenue_terms")

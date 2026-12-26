"""Circle blocked words managed in Studio, seeded with the starter list (D-077).

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.modules.circles.starter_words import STARTER_WORDS

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    table = op.create_table(
        "circle_blocked_words",
        sa.Column("word", sa.String(length=60), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("language", sa.String(length=8), nullable=False),
        sa.Column("starter", sa.Boolean(), nullable=False),
        sa.Column("added_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('word', 'phrase')", name=op.f("ck_circle_blocked_words_kind")),
        sa.ForeignKeyConstraint(
            ["added_by"],
            ["users.id"],
            name=op.f("fk_circle_blocked_words_added_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("word", name=op.f("pk_circle_blocked_words")),
    )
    op.bulk_insert(
        table,
        [
            {
                "word": word,
                "kind": "phrase" if " " in word else "word",
                "language": language,
                "starter": True,
            }
            for word, language in STARTER_WORDS
        ],
    )


def downgrade() -> None:
    op.drop_table("circle_blocked_words")

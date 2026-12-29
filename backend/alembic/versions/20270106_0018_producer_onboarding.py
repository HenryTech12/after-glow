"""Producer onboarding (P1, D-101 to D-104): the open call's applications, accepted online
licences with their declarations, episode stills, and the two producer notices.

Revision ID: 0018
Revises: 0017
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_KINDS = (
    "'party_invite', 'party_reminder', 'party_live', 'party_cancelled', 'new_episode', "
    "'mention', 'reply', 'party_request', 'request_arrived'"
)
NEW_KINDS = OLD_KINDS + ", 'producer_approved', 'producer_declined'"


def upgrade() -> None:
    op.create_table(
        "producer_applications",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("legal_name", sa.String(length=120), nullable=False),
        sa.Column("company", sa.String(length=120), nullable=False),
        sa.Column("applicant_role", sa.String(length=14), nullable=False),
        sa.Column("country", sa.String(length=2), nullable=False),
        sa.Column("phone", sa.String(length=32), nullable=False),
        sa.Column("website", sa.String(length=300), nullable=False),
        sa.Column("film_title", sa.String(length=120), nullable=False),
        sa.Column("film_kind", sa.String(length=6), nullable=False),
        sa.Column("film_year", sa.SmallInteger(), nullable=False),
        sa.Column("film_language", sa.String(length=8), nullable=False),
        sa.Column("synopsis", sa.String(length=1000), nullable=False),
        sa.Column("screener_url", sa.String(length=300), nullable=False),
        sa.Column("rights_statement", sa.String(length=8), nullable=False),
        sa.Column("note", sa.String(length=1000), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("decided_by", sa.UUID(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decline_reason", sa.String(length=300), nullable=False),
        sa.CheckConstraint(
            "applicant_role IN ('producer', 'director', 'distributor', 'rights_holder')",
            name=op.f("ck_producer_applications_applicant_role"),
        ),
        sa.CheckConstraint(
            "film_kind IN ('movie', 'series')", name=op.f("ck_producer_applications_film_kind")
        ),
        sa.CheckConstraint(
            "rights_statement IN ('own_all', 'licensed')",
            name=op.f("ck_producer_applications_rights_statement"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'declined', 'withdrawn')",
            name=op.f("ck_producer_applications_status"),
        ),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            name=op.f("fk_producer_applications_decided_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_producer_applications_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_producer_applications")),
    )
    op.create_index(
        "ix_producer_applications_queue",
        "producer_applications",
        ["status", "created_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_producer_applications_user_id"), "producer_applications", ["user_id"], unique=False
    )
    op.create_index(
        "uq_producer_applications_pending",
        "producer_applications",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.create_table(
        "licence_acceptances",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("agreement_version", sa.String(length=40), nullable=False),
        sa.Column("placeholder", sa.Boolean(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("text_sha256", sa.String(length=64), nullable=False),
        sa.Column("licensor", sa.String(length=160), nullable=False),
        sa.Column("signer_name", sa.String(length=120), nullable=False),
        sa.Column("signer_capacity", sa.String(length=120), nullable=False),
        sa.Column("territory_mode", sa.String(length=9), nullable=False),
        sa.Column("territories", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("term_years", sa.SmallInteger(), nullable=False),
        sa.Column("downloads", sa.Boolean(), nullable=False),
        sa.Column("clips", sa.Boolean(), nullable=False),
        sa.Column("guest_playback", sa.Boolean(), nullable=False),
        sa.Column("translation", sa.Boolean(), nullable=False),
        sa.Column("music_basis", sa.String(length=8), nullable=False),
        sa.Column("music_tracks", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("cast_consent", sa.Boolean(), nullable=False),
        sa.Column("minors", sa.Boolean(), nullable=False),
        sa.Column("guardian_consent", sa.Boolean(), nullable=False),
        sa.Column("ip", sa.String(length=45), nullable=False),
        sa.Column("user_agent", sa.String(length=300), nullable=False),
        sa.Column(
            "accepted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("superseded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "music_basis IN ('original', 'licensed', 'mixed', 'none')",
            name=op.f("ck_licence_acceptances_music_basis"),
        ),
        sa.CheckConstraint(
            "NOT minors OR guardian_consent", name=op.f("ck_licence_acceptances_guardian_consent")
        ),
        sa.CheckConstraint("cast_consent", name=op.f("ck_licence_acceptances_cast_consent")),
        sa.CheckConstraint(
            "term_years BETWEEN 1 AND 10", name=op.f("ck_licence_acceptances_term_years")
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_licence_acceptances_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_licence_acceptances_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_licence_acceptances")),
    )
    op.create_index(
        op.f("ix_licence_acceptances_title_id"), "licence_acceptances", ["title_id"], unique=False
    )
    op.create_index(
        "uq_licence_acceptances_current",
        "licence_acceptances",
        ["title_id"],
        unique=True,
        postgresql_where=sa.text("superseded_at IS NULL"),
    )
    op.add_column("episodes", sa.Column("still_key", sa.String(length=160), nullable=True))
    op.add_column("episodes", sa.Column("still_source", sa.String(length=6), nullable=True))
    op.add_column(
        "episodes",
        sa.Column("still_status", sa.String(length=10), server_default="none", nullable=False),
    )
    op.add_column(
        "episodes",
        sa.Column("still_error", sa.String(length=200), server_default="", nullable=False),
    )
    op.add_column("episodes", sa.Column("still_request", sa.String(length=16), nullable=True))
    op.add_column("episodes", sa.Column("still_pending", sa.String(length=220), nullable=True))
    op.create_check_constraint(
        "still_status", "episodes", "still_status IN ('none', 'processing', 'ready', 'failed')"
    )
    op.create_check_constraint("still_source", "episodes", "still_source IN ('frame', 'upload')")
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({NEW_KINDS})")


def downgrade() -> None:
    op.execute("DELETE FROM notifications WHERE kind IN ('producer_approved', 'producer_declined')")
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({OLD_KINDS})")
    op.drop_constraint("still_source", "episodes", type_="check")
    op.drop_constraint("still_status", "episodes", type_="check")
    op.drop_column("episodes", "still_pending")
    op.drop_column("episodes", "still_request")
    op.drop_column("episodes", "still_error")
    op.drop_column("episodes", "still_status")
    op.drop_column("episodes", "still_source")
    op.drop_column("episodes", "still_key")
    op.drop_index(
        "uq_licence_acceptances_current",
        table_name="licence_acceptances",
        postgresql_where=sa.text("superseded_at IS NULL"),
    )
    op.drop_index(op.f("ix_licence_acceptances_title_id"), table_name="licence_acceptances")
    op.drop_table("licence_acceptances")
    op.drop_index(
        "uq_producer_applications_pending",
        table_name="producer_applications",
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.drop_index(op.f("ix_producer_applications_user_id"), table_name="producer_applications")
    op.drop_index("ix_producer_applications_queue", table_name="producer_applications")
    op.drop_table("producer_applications")

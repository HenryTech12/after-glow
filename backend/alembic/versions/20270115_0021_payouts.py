"""Producer payouts (P3, D-114 to D-121): Paystack fees on payments, payout checks on playback
sessions, bank accounts, ad revenue, watch flags and the payout blocklist, runs, earnings,
lines, transfers and the producer ledger.

Revision ID: 0021
Revises: 0020
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)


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


def upgrade() -> None:
    op.add_column(
        "payments",
        sa.Column("fees_kobo", sa.BigInteger(), server_default="0", nullable=False),
    )
    op.add_column("playback_sessions", sa.Column("network_hash", sa.String(16)))
    op.add_column(
        "playback_sessions",
        sa.Column("automated", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_index(
        "ix_playback_sessions_qualified_at",
        "playback_sessions",
        ["qualified_at"],
        postgresql_where=sa.text("qualified_at IS NOT NULL"),
    )

    op.create_table(
        "payout_accounts",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        _user("user_id", nullable=False, cascade=True),
        sa.Column("bank_code", sa.String(12), nullable=False),
        sa.Column("bank_name", sa.String(120), nullable=False),
        sa.Column("account_number_enc", sa.Text(), nullable=False),
        sa.Column("last4", sa.String(4), nullable=False),
        sa.Column("account_name", sa.String(160), nullable=False),
        sa.Column("recipient_code", sa.String(40), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("hold_until", sa.DateTime(timezone=True)),
        _now(),
        sa.Column("activated_at", sa.DateTime(timezone=True)),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('active', 'pending', 'replaced', 'cancelled')", name="status"
        ),
    )
    op.create_index("ix_payout_accounts_user_id", "payout_accounts", ["user_id"])
    op.create_index(
        "uq_payout_accounts_live",
        "payout_accounts",
        ["user_id", "status"],
        unique=True,
        postgresql_where=sa.text("status IN ('active', 'pending')"),
    )

    op.create_table(
        "ad_revenue",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("sponsor", sa.String(120), nullable=False),
        sa.Column("ad_id", sa.String(24), sa.ForeignKey("ads.id", ondelete="SET NULL")),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("vat_kobo", sa.BigInteger(), nullable=False),
        sa.Column("net_kobo", sa.BigInteger(), nullable=False),
        sa.Column("note", sa.String(300), nullable=False),
        _user("recorded_by"),
        _now(),
        sa.CheckConstraint("amount_kobo > 0 AND vat_kobo >= 0 AND net_kobo >= 0", name="amounts"),
        sa.CheckConstraint("vat_kobo + net_kobo = amount_kobo", name="split"),
        sa.CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month"),
    )
    op.create_index("ix_ad_revenue_month", "ad_revenue", ["month"])

    op.create_table(
        "payout_blocklist",
        sa.Column("user_id", UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("reason", sa.String(300), nullable=False),
        _user("blocked_by"),
        _now(),
    )

    op.create_table(
        "watch_flags",
        sa.Column(
            "session_id",
            sa.String(32),
            sa.ForeignKey("playback_sessions.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("reason", sa.String(20), primary_key=True),
        sa.Column("note", sa.String(300), nullable=False),
        _user("flagged_by"),
        _now(),
        sa.Column("cleared_at", sa.DateTime(timezone=True)),
        _user("cleared_by"),
        sa.Column("clear_note", sa.String(300)),
        sa.CheckConstraint(
            "reason IN ('blocked_account', 'automation', 'account_hours', 'repeat_views', "
            "'shared_network', 'manual')",
            name="reason",
        ),
    )

    op.create_table(
        "payout_runs",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("figures", postgresql.JSONB(), nullable=False),
        _user("prepared_by"),
        _now("prepared_at"),
        _user("approved_by"),
        sa.Column("approved_at", sa.DateTime(timezone=True)),
        sa.Column("discarded_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('draft', 'approved', 'discarded')", name="status"),
        sa.CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month"),
    )
    op.create_index(
        "uq_payout_runs_month",
        "payout_runs",
        ["month"],
        unique=True,
        postgresql_where=sa.text("status IN ('draft', 'approved')"),
    )

    op.create_table(
        "payout_earnings",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "run_id", UUID, sa.ForeignKey("payout_runs.id", ondelete="CASCADE"), nullable=False
        ),
        _user("producer_id"),
        sa.Column("title_id", sa.String(64), sa.ForeignKey("titles.id", ondelete="SET NULL")),
        sa.Column("title_name", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("views", sa.Integer(), nullable=False),
        sa.Column("qualified_seconds", sa.Float(), nullable=False),
        sa.Column("excluded_seconds", sa.Float(), nullable=False),
        sa.Column("gross_kobo", sa.BigInteger(), nullable=False),
        sa.Column("fees_kobo", sa.BigInteger(), nullable=False),
        sa.Column("share_bp", sa.Integer(), nullable=False),
        sa.Column("share_kobo", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("kind IN ('pool', 'premiere')", name="kind"),
    )
    op.create_index("ix_payout_earnings_run_producer", "payout_earnings", ["run_id", "producer_id"])

    op.create_table(
        "payout_lines",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "run_id", UUID, sa.ForeignKey("payout_runs.id", ondelete="CASCADE"), nullable=False
        ),
        _user("producer_id"),
        sa.Column("producer_name", sa.String(160), nullable=False),
        sa.Column("producer_email", sa.String(320), nullable=False),
        sa.Column("licensor", sa.String(300), nullable=False),
        sa.Column("earnings_kobo", sa.BigInteger(), nullable=False),
        sa.Column("withholding_kobo", sa.BigInteger(), nullable=False),
        sa.Column("reserve_kobo", sa.BigInteger(), nullable=False),
        sa.Column("released_kobo", sa.BigInteger(), nullable=False),
        sa.Column("carried_kobo", sa.BigInteger(), nullable=False),
        sa.Column("payable_kobo", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("account_id", UUID, sa.ForeignKey("payout_accounts.id", ondelete="SET NULL")),
        sa.Column("bank_name", sa.String(120)),
        sa.Column("account_last4", sa.String(4)),
        sa.Column("account_name", sa.String(160)),
        sa.Column("name_differs", sa.Boolean(), nullable=False),
        sa.CheckConstraint(
            "status IN ('pay', 'below_minimum', 'no_account', 'account_on_hold', 'nothing_due')",
            name="status",
        ),
    )
    op.create_index(
        "uq_payout_lines_run_producer", "payout_lines", ["run_id", "producer_id"], unique=True
    )

    op.create_table(
        "payout_transfers",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "line_id", UUID, sa.ForeignKey("payout_lines.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("attempt", sa.SmallInteger(), nullable=False),
        sa.Column("reference", sa.String(50), nullable=False, unique=True),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("recipient_code", sa.String(40), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("transfer_code", sa.String(40)),
        sa.Column("failure", sa.String(200)),
        _now(),
        _now("updated_at"),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('queued', 'pending', 'otp', 'success', 'failed', 'reversed', 'unknown')",
            name="status",
        ),
        sa.CheckConstraint("amount_kobo > 0", name="amount"),
    )
    op.create_index(
        "uq_payout_transfers_live",
        "payout_transfers",
        ["line_id"],
        unique=True,
        postgresql_where=sa.text("status NOT IN ('failed', 'reversed')"),
    )

    op.create_table(
        "producer_ledger",
        sa.Column("id", UUID, primary_key=True, server_default=sa.text("gen_random_uuid()")),
        _user("producer_id", nullable=False, cascade=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("run_id", UUID, sa.ForeignKey("payout_runs.id", ondelete="SET NULL")),
        sa.Column("transfer_id", UUID, sa.ForeignKey("payout_transfers.id", ondelete="SET NULL")),
        sa.Column("release_at", sa.DateTime(timezone=True)),
        sa.Column("released_at", sa.DateTime(timezone=True)),
        _now(),
        sa.CheckConstraint(
            "kind IN ('earning', 'withholding', 'reserve_held', 'reserve_released', 'payout', "
            "'payout_returned')",
            name="kind",
        ),
    )
    op.create_index("ix_producer_ledger_producer", "producer_ledger", ["producer_id", "created_at"])
    op.create_index(
        "ix_producer_ledger_reserve_due",
        "producer_ledger",
        ["release_at"],
        postgresql_where=sa.text("kind = 'reserve_held' AND released_at IS NULL"),
    )


def downgrade() -> None:
    for table in (
        "producer_ledger",
        "payout_transfers",
        "payout_lines",
        "payout_earnings",
        "payout_runs",
        "watch_flags",
        "payout_blocklist",
        "ad_revenue",
        "payout_accounts",
    ):
        op.drop_table(table)
    op.drop_index("ix_playback_sessions_qualified_at", table_name="playback_sessions")
    op.drop_column("playback_sessions", "automated")
    op.drop_column("playback_sessions", "network_hash")
    op.drop_column("payments", "fees_kobo")

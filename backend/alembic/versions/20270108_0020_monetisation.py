"""Monetisation (P2, D-107 to D-112): the payments ledger, webhook events, refunds, Premium
subscriptions and their Paystack plans, premieres with tickets and party seats, house ads.

Revision ID: 0020
Revises: 0019
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "billing_plans",
        sa.Column("interval", sa.String(length=10), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("plan_code", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("interval", "amount_kobo", name=op.f("pk_billing_plans")),
        sa.UniqueConstraint("plan_code", name=op.f("uq_billing_plans_plan_code")),
    )
    op.create_table(
        "payment_events",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("event", sa.String(length=60), nullable=False),
        sa.Column("reference", sa.String(length=100), nullable=True),
        sa.Column("outcome", sa.String(length=40), nullable=False),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_events")),
    )
    op.create_index(
        op.f("ix_payment_events_reference"), "payment_events", ["reference"], unique=False
    )
    op.create_table(
        "ads",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("placement", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("sponsor", sa.String(length=80), nullable=False),
        sa.Column("headline", sa.String(length=90), nullable=False),
        sa.Column("click_url", sa.String(length=500), nullable=True),
        sa.Column("image_key", sa.String(length=200), nullable=True),
        sa.Column("image_status", sa.String(length=10), nullable=False),
        sa.Column("image_error", sa.String(length=200), nullable=False),
        sa.Column("image_pending", sa.String(length=200), nullable=True),
        sa.Column("image_request", sa.String(length=16), nullable=True),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("weight", sa.SmallInteger(), nullable=False),
        sa.Column("seconds", sa.SmallInteger(), nullable=False),
        sa.Column("skip_after", sa.SmallInteger(), nullable=False),
        sa.Column("territories", sa.ARRAY(sa.String(length=2)), nullable=False),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "image_status IN ('none', 'processing', 'ready', 'failed')",
            name=op.f("ck_ads_image_status"),
        ),
        sa.CheckConstraint("placement IN ('preroll', 'banner')", name=op.f("ck_ads_placement")),
        sa.CheckConstraint("status IN ('draft', 'active', 'paused')", name=op.f("ck_ads_status")),
        sa.CheckConstraint("seconds BETWEEN 3 AND 15", name=op.f("ck_ads_seconds")),
        sa.CheckConstraint(
            "skip_after BETWEEN 0 AND 5 AND skip_after <= seconds", name=op.f("ck_ads_skip_after")
        ),
        sa.CheckConstraint("weight BETWEEN 1 AND 10", name=op.f("ck_ads_weight")),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_ads_created_by_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ads")),
    )
    op.create_table(
        "subscriptions",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("interval", sa.String(length=10), nullable=False),
        sa.Column("renews", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=14), nullable=False),
        sa.Column("price_kobo", sa.BigInteger(), nullable=False),
        sa.Column("current_period_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("grace_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("plan_code", sa.String(length=64), nullable=True),
        sa.Column("customer_code", sa.String(length=64), nullable=True),
        sa.Column("provider_code", sa.String(length=64), nullable=True),
        sa.Column("email_token_enc", sa.Text(), nullable=True),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("extras", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.CheckConstraint(
            "interval IN ('monthly', 'yearly')", name=op.f("ck_subscriptions_interval")
        ),
        sa.CheckConstraint(
            "status IN ('active', 'non_renewing', 'past_due', 'ended')",
            name=op.f("ck_subscriptions_status"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_subscriptions_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_subscriptions")),
        sa.UniqueConstraint("provider_code", name=op.f("uq_subscriptions_provider_code")),
    )
    op.create_index(
        op.f("ix_subscriptions_customer_code"), "subscriptions", ["customer_code"], unique=False
    )
    op.create_index(
        "ix_subscriptions_period_end",
        "subscriptions",
        ["status", "current_period_end"],
        unique=False,
    )
    op.create_index(op.f("ix_subscriptions_user_id"), "subscriptions", ["user_id"], unique=False)
    op.create_index(
        "uq_subscriptions_live",
        "subscriptions",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('active', 'non_renewing', 'past_due')"),
    )
    op.create_table(
        "ad_stats",
        sa.Column("ad_id", sa.String(length=24), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("impressions", sa.Integer(), nullable=False),
        sa.Column("clicks", sa.Integer(), nullable=False),
        sa.Column("skips", sa.Integer(), nullable=False),
        sa.Column("completes", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["ad_id"], ["ads.id"], name=op.f("fk_ad_stats_ad_id_ads"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("ad_id", "day", name=op.f("pk_ad_stats")),
    )
    op.create_table(
        "payments",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("reference", sa.String(length=100), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("idempotency_key", sa.String(length=80), nullable=True),
        sa.Column("purpose", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("interval", sa.String(length=10), nullable=True),
        sa.Column("renews", sa.Boolean(), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=True),
        sa.Column("party_id", sa.String(length=24), nullable=True),
        sa.Column("seats", sa.Integer(), nullable=True),
        sa.Column("subscription_id", sa.UUID(), nullable=True),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("vat_rate_bp", sa.Integer(), nullable=False),
        sa.Column("vat_kobo", sa.BigInteger(), nullable=False),
        sa.Column("net_kobo", sa.BigInteger(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("plan_code", sa.String(length=64), nullable=True),
        sa.Column("provider", sa.String(length=12), nullable=False),
        sa.Column("provider_id", sa.String(length=40), nullable=True),
        sa.Column("channel", sa.String(length=20), nullable=True),
        sa.Column("authorization_url", sa.Text(), nullable=True),
        sa.Column("failure", sa.String(length=200), nullable=True),
        sa.Column("refund_state", sa.String(length=8), nullable=False),
        sa.Column("refunded_kobo", sa.BigInteger(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("receipt_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "interval IS NULL OR interval IN ('monthly', 'yearly')",
            name=op.f("ck_payments_interval"),
        ),
        sa.CheckConstraint(
            "purpose IN ('premium', 'premium_renewal', 'ticket', 'party_tickets')",
            name=op.f("ck_payments_purpose"),
        ),
        sa.CheckConstraint(
            "refund_state IN ('none', 'pending', 'partial', 'full')",
            name=op.f("ck_payments_refund_state"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'success', 'failed', 'abandoned')",
            name=op.f("ck_payments_status"),
        ),
        sa.CheckConstraint(
            "amount_kobo > 0 AND vat_kobo >= 0 AND net_kobo >= 0 AND vat_kobo + net_kobo = amount_kobo",
            name=op.f("ck_payments_amounts"),
        ),
        sa.CheckConstraint(
            "refunded_kobo BETWEEN 0 AND amount_kobo", name=op.f("ck_payments_refunded")
        ),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["subscriptions.id"],
            name=op.f("fk_payments_subscription_id_subscriptions"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_payments_title_id_titles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_payments_user_id_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payments")),
        sa.UniqueConstraint("reference", name=op.f("uq_payments_reference")),
    )
    op.create_index("ix_payments_paid", "payments", ["paid_at"], unique=False)
    op.create_index(
        op.f("ix_payments_subscription_id"), "payments", ["subscription_id"], unique=False
    )
    op.create_index(op.f("ix_payments_title_id"), "payments", ["title_id"], unique=False)
    op.create_index("ix_payments_user", "payments", ["user_id", "created_at"], unique=False)
    op.create_index(
        "uq_payments_idempotency",
        "payments",
        ["user_id", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )
    op.create_table(
        "premieres",
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("price_kobo", sa.BigInteger(), nullable=False),
        sa.Column("access_hours", sa.Integer(), nullable=False),
        sa.Column("updated_by", sa.UUID(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "access_hours BETWEEN 1 AND 336", name=op.f("ck_premieres_access_hours")
        ),
        sa.CheckConstraint("ends_at > starts_at", name=op.f("ck_premieres_window")),
        sa.CheckConstraint("price_kobo >= 10000", name=op.f("ck_premieres_price")),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_premieres_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by"],
            ["users.id"],
            name=op.f("fk_premieres_updated_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("title_id", name=op.f("pk_premieres")),
    )
    op.create_table(
        "refunds",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("payment_id", sa.UUID(), nullable=False),
        sa.Column("amount_kobo", sa.BigInteger(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("end_access", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("provider_id", sa.String(length=40), nullable=True),
        sa.Column("requested_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending', 'processed', 'failed')", name=op.f("ck_refunds_status")
        ),
        sa.CheckConstraint("amount_kobo > 0", name=op.f("ck_refunds_amount")),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["payments.id"],
            name=op.f("fk_refunds_payment_id_payments"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["requested_by"],
            ["users.id"],
            name=op.f("fk_refunds_requested_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_refunds")),
        sa.UniqueConstraint("provider_id", name=op.f("uq_refunds_provider_id")),
    )
    op.create_index(op.f("ix_refunds_payment_id"), "refunds", ["payment_id"], unique=False)
    op.create_table(
        "party_ticket_packs",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("payment_id", sa.UUID(), nullable=False),
        sa.Column("seats", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("seats BETWEEN 1 AND 50", name=op.f("ck_party_ticket_packs_seats")),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_ticket_packs_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["payments.id"],
            name=op.f("fk_party_ticket_packs_payment_id_payments"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_party_ticket_packs_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_party_ticket_packs")),
        sa.UniqueConstraint("payment_id", name=op.f("uq_party_ticket_packs_payment_id")),
    )
    op.create_index(
        op.f("ix_party_ticket_packs_party_id"), "party_ticket_packs", ["party_id"], unique=False
    )
    op.create_table(
        "premiere_tickets",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("payment_id", sa.UUID(), nullable=True),
        sa.Column("pack_id", sa.UUID(), nullable=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('purchase', 'party')", name=op.f("ck_premiere_tickets_source")
        ),
        sa.CheckConstraint("ends_at > starts_at", name=op.f("ck_premiere_tickets_window")),
        sa.ForeignKeyConstraint(
            ["pack_id"],
            ["party_ticket_packs.id"],
            name=op.f("fk_premiere_tickets_pack_id_party_ticket_packs"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["payments.id"],
            name=op.f("fk_premiere_tickets_payment_id_payments"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_premiere_tickets_title_id_titles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_premiere_tickets_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_premiere_tickets")),
    )
    op.create_index(
        "ix_premiere_tickets_holder",
        "premiere_tickets",
        ["user_id", "title_id", "ends_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_premiere_tickets_pack_id"), "premiere_tickets", ["pack_id"], unique=False
    )
    op.create_index(
        op.f("ix_premiere_tickets_payment_id"), "premiere_tickets", ["payment_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_premiere_tickets_payment_id"), table_name="premiere_tickets")
    op.drop_index(op.f("ix_premiere_tickets_pack_id"), table_name="premiere_tickets")
    op.drop_index("ix_premiere_tickets_holder", table_name="premiere_tickets")
    op.drop_table("premiere_tickets")
    op.drop_index(op.f("ix_party_ticket_packs_party_id"), table_name="party_ticket_packs")
    op.drop_table("party_ticket_packs")
    op.drop_index(op.f("ix_refunds_payment_id"), table_name="refunds")
    op.drop_table("refunds")
    op.drop_table("premieres")
    op.drop_index(
        "uq_payments_idempotency",
        table_name="payments",
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )
    op.drop_index("ix_payments_user", table_name="payments")
    op.drop_index(op.f("ix_payments_title_id"), table_name="payments")
    op.drop_index(op.f("ix_payments_subscription_id"), table_name="payments")
    op.drop_index("ix_payments_paid", table_name="payments")
    op.drop_table("payments")
    op.drop_table("ad_stats")
    op.drop_index(
        "uq_subscriptions_live",
        table_name="subscriptions",
        postgresql_where=sa.text("status IN ('active', 'non_renewing', 'past_due')"),
    )
    op.drop_index(op.f("ix_subscriptions_user_id"), table_name="subscriptions")
    op.drop_index("ix_subscriptions_period_end", table_name="subscriptions")
    op.drop_index(op.f("ix_subscriptions_customer_code"), table_name="subscriptions")
    op.drop_table("subscriptions")
    op.drop_table("ads")
    op.drop_index(op.f("ix_payment_events_reference"), table_name="payment_events")
    op.drop_table("payment_events")
    op.drop_table("billing_plans")

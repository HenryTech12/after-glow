"""Watch parties: rooms, codes, members, invites, reminders, chat; in-app notifications
(D-080).

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-31
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "parties",
        sa.Column("id", sa.String(length=24), nullable=False),
        sa.Column("title_id", sa.String(length=64), nullable=False),
        sa.Column("episode_id", sa.String(length=96), nullable=True),
        sa.Column("host_user_id", sa.UUID(), nullable=False),
        sa.Column("host_profile_id", sa.UUID(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("live_notified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked", sa.Boolean(), nullable=False),
        sa.Column("approve_code_joins", sa.Boolean(), nullable=False),
        sa.Column("shared_control", sa.Boolean(), nullable=False),
        sa.Column("max_members", sa.Integer(), nullable=False),
        sa.Column("video_slots", sa.Integer(), nullable=False),
        sa.Column("position_sec", sa.Float(), nullable=False),
        sa.Column("playing", sa.Boolean(), nullable=False),
        sa.Column("playback_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("recap", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "extensions",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("max_members BETWEEN 2 AND 50", name=op.f("ck_parties_max_members")),
        sa.CheckConstraint("video_slots BETWEEN 0 AND 25", name=op.f("ck_parties_video_slots")),
        sa.ForeignKeyConstraint(
            ["episode_id"],
            ["episodes.id"],
            name=op.f("fk_parties_episode_id_episodes"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["host_profile_id"],
            ["profiles.id"],
            name=op.f("fk_parties_host_profile_id_profiles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["host_user_id"],
            ["users.id"],
            name=op.f("fk_parties_host_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["title_id"], ["titles.id"], name=op.f("fk_parties_title_id_titles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_parties")),
    )
    op.create_index(op.f("ix_parties_host_user_id"), "parties", ["host_user_id"], unique=False)
    op.create_index("ix_parties_starts_at", "parties", ["starts_at"], unique=False)
    op.create_index(op.f("ix_parties_title_id"), "parties", ["title_id"], unique=False)
    op.create_table(
        "notifications",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("key", sa.String(length=96), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("body", sa.String(length=200), nullable=False),
        sa.Column("href", sa.String(length=200), nullable=False),
        sa.Column("party_id", sa.String(length=24), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "kind IN ('party_invite', 'party_reminder', 'party_live', 'party_cancelled', 'new_episode', 'mention', 'reply')",
            name=op.f("ck_notifications_kind"),
        ),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_notifications_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_notifications_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notifications")),
        sa.UniqueConstraint("user_id", "key", name=op.f("uq_notifications_user_id")),
    )
    op.create_index(
        "ix_notifications_user_created", "notifications", ["user_id", "created_at"], unique=False
    )
    op.create_table(
        "party_codes",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("code_hash", sa.LargeBinary(length=32), nullable=False),
        sa.Column("code_sealed", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_codes_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_party_codes")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_party_codes_code_hash")),
    )
    op.create_index(op.f("ix_party_codes_party_id"), "party_codes", ["party_id"], unique=False)
    op.create_table(
        "party_invites",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("email_hash", sa.LargeBinary(length=32), nullable=True),
        sa.Column("label", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("invited_by", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'accepted', 'declined', 'lapsed')",
            name=op.f("ck_party_invites_status"),
        ),
        sa.ForeignKeyConstraint(
            ["invited_by"],
            ["users.id"],
            name=op.f("fk_party_invites_invited_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_invites_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_party_invites_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_party_invites")),
        sa.UniqueConstraint("party_id", "email_hash", name=op.f("uq_party_invites_party_id")),
    )
    op.create_index("ix_party_invites_user", "party_invites", ["user_id", "status"], unique=False)
    op.create_index(
        "uq_party_invites_party_user",
        "party_invites",
        ["party_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("user_id IS NOT NULL"),
    )
    op.create_table(
        "party_members",
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("profile_id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("role", sa.String(length=8), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("via", sa.String(length=8), nullable=False),
        sa.Column("muted", sa.Boolean(), nullable=False),
        sa.Column(
            "joined_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("left_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("role IN ('host', 'member')", name=op.f("ck_party_members_role")),
        sa.CheckConstraint(
            "status IN ('joined', 'pending', 'left', 'removed')",
            name=op.f("ck_party_members_status"),
        ),
        sa.CheckConstraint("via IN ('host', 'invite', 'code')", name=op.f("ck_party_members_via")),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_members_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_party_members_profile_id_profiles"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_party_members_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("party_id", "profile_id", name=op.f("pk_party_members")),
    )
    op.create_index("ix_party_members_user", "party_members", ["user_id", "status"], unique=False)
    op.create_table(
        "party_messages",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("profile_id", sa.UUID(), nullable=True),
        sa.Column("author_name", sa.String(length=40), nullable=False),
        sa.Column("author_avatar", sa.String(length=10), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("body", sa.String(length=500), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("reply_to_id", sa.String(length=32), nullable=True),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("reports", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('chat', 'system')", name=op.f("ck_party_messages_kind")),
        sa.CheckConstraint(
            "status IN ('visible', 'hidden')", name=op.f("ck_party_messages_status")
        ),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_messages_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["profile_id"],
            ["profiles.id"],
            name=op.f("fk_party_messages_profile_id_profiles"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_party_messages_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_party_messages")),
    )
    op.create_index(
        "ix_party_messages_party_created",
        "party_messages",
        ["party_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_party_messages_user_created", "party_messages", ["user_id", "created_at"], unique=False
    )
    op.create_table(
        "party_reminders",
        sa.Column("party_id", sa.String(length=24), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["party_id"],
            ["parties.id"],
            name=op.f("fk_party_reminders_party_id_parties"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_party_reminders_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("party_id", "user_id", name=op.f("pk_party_reminders")),
    )
    op.create_index(
        op.f("ix_party_reminders_user_id"), "party_reminders", ["user_id"], unique=False
    )
    op.create_table(
        "party_message_reports",
        sa.Column("message_id", sa.String(length=32), nullable=False),
        sa.Column("reporter_id", sa.UUID(), nullable=False),
        sa.Column("reason", sa.String(length=16), nullable=False),
        sa.Column("note", sa.String(length=200), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["message_id"],
            ["party_messages.id"],
            name=op.f("fk_party_message_reports_message_id_party_messages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["reporter_id"],
            ["users.id"],
            name=op.f("fk_party_message_reports_reporter_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("message_id", "reporter_id", name=op.f("pk_party_message_reports")),
    )


def downgrade() -> None:
    op.drop_table("party_message_reports")
    op.drop_index(op.f("ix_party_reminders_user_id"), table_name="party_reminders")
    op.drop_table("party_reminders")
    op.drop_index("ix_party_messages_user_created", table_name="party_messages")
    op.drop_index("ix_party_messages_party_created", table_name="party_messages")
    op.drop_table("party_messages")
    op.drop_index("ix_party_members_user", table_name="party_members")
    op.drop_table("party_members")
    op.drop_index(
        "uq_party_invites_party_user",
        table_name="party_invites",
        postgresql_where=sa.text("user_id IS NOT NULL"),
    )
    op.drop_index("ix_party_invites_user", table_name="party_invites")
    op.drop_table("party_invites")
    op.drop_index(op.f("ix_party_codes_party_id"), table_name="party_codes")
    op.drop_table("party_codes")
    op.drop_index("ix_notifications_user_created", table_name="notifications")
    op.drop_table("notifications")
    op.drop_index(op.f("ix_parties_title_id"), table_name="parties")
    op.drop_index("ix_parties_starts_at", table_name="parties")
    op.drop_index(op.f("ix_parties_host_user_id"), table_name="parties")
    op.drop_table("parties")

"""Party requests (invites from people the invitee doesn't follow, D-083) and party chat in the
Studio moderation queue (D-084): a 'request' invite status, a setting to turn requests off, a
'held' message status for messages hidden by reports, and who reviewed what.

Revision ID: 0013
Revises: 0012
Create Date: 2027-01-01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


OLD_KINDS = (
    "'party_invite', 'party_reminder', 'party_live', 'party_cancelled', 'new_episode', "
    "'mention', 'reply'"
)
NEW_KINDS = OLD_KINDS + ", 'party_request'"


def upgrade() -> None:
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({NEW_KINDS})")
    op.drop_constraint("status", "party_invites", type_="check")
    op.create_check_constraint(
        "status",
        "party_invites",
        "status IN ('pending', 'request', 'accepted', 'declined', 'lapsed')",
    )
    op.add_column(
        "user_settings",
        sa.Column("party_requests", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.drop_constraint("status", "party_messages", type_="check")
    op.create_check_constraint(
        "status", "party_messages", "status IN ('visible', 'held', 'hidden')"
    )
    op.add_column("party_messages", sa.Column("moderated_by", sa.UUID(), nullable=True))
    op.add_column(
        "party_messages", sa.Column("moderated_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_foreign_key(
        op.f("fk_party_messages_moderated_by_users"),
        "party_messages",
        "users",
        ["moderated_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column(
        "party_message_reports", sa.Column("resolution", sa.String(length=16), nullable=True)
    )
    # The Studio queue: open reports, newest work first.
    op.create_index(
        "ix_party_message_reports_open",
        "party_message_reports",
        ["message_id"],
        postgresql_where=sa.text("resolved_at IS NULL"),
    )


def downgrade() -> None:
    op.execute("DELETE FROM notifications WHERE kind = 'party_request'")
    op.drop_constraint("kind", "notifications", type_="check")
    op.create_check_constraint("kind", "notifications", f"kind IN ({OLD_KINDS})")
    op.drop_index("ix_party_message_reports_open", table_name="party_message_reports")
    op.drop_column("party_message_reports", "resolution")
    op.drop_constraint(
        op.f("fk_party_messages_moderated_by_users"), "party_messages", type_="foreignkey"
    )
    op.drop_column("party_messages", "moderated_at")
    op.drop_column("party_messages", "moderated_by")
    op.execute("UPDATE party_messages SET status = 'hidden' WHERE status = 'held'")
    op.drop_constraint("status", "party_messages", type_="check")
    op.create_check_constraint("status", "party_messages", "status IN ('visible', 'hidden')")
    op.drop_column("user_settings", "party_requests")
    op.execute("UPDATE party_invites SET status = 'declined' WHERE status = 'request'")
    op.drop_constraint("status", "party_invites", type_="check")
    op.create_check_constraint(
        "status",
        "party_invites",
        "status IN ('pending', 'accepted', 'declined', 'lapsed')",
    )

"""Catalogue rule D-088 (replaces D-064): every title is licensed directly from its producer or
rights owner. The licence types become a non-exclusive or an exclusive direct licence.

Owner-permission records become non-exclusive direct licences. Public-domain and Creative
Commons records lose their type: such titles can no longer be published or shown until a
direct licence is recorded (their source and proof stay, for the record).

Revision ID: 0014
Revises: 0013
Create Date: 2027-01-02
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_TYPES = (
    "'public_domain', 'cc0', 'cc_by', 'cc_by_sa', 'cc_by_nd', 'cc_by_nc', 'cc_by_nc_sa', "
    "'cc_by_nc_nd', 'owner_permission'"
)
NEW_TYPES = "'direct_non_exclusive', 'direct_exclusive'"


def upgrade() -> None:
    op.drop_constraint("licence_type", "licences", type_="check")
    op.execute(
        "UPDATE licences SET licence_type = 'direct_non_exclusive' "
        "WHERE licence_type = 'owner_permission'"
    )
    # NEW_TYPES and OLD_TYPES are constants of this file, not input.
    op.execute(f"UPDATE licences SET licence_type = NULL WHERE licence_type NOT IN ({NEW_TYPES})")  # noqa: S608
    op.create_check_constraint("licence_type", "licences", f"licence_type IN ({NEW_TYPES})")


def downgrade() -> None:
    # Both direct types go back to owner permission; open-licence types cleared on upgrade are
    # not restored (their source and proof are still on the record).
    op.drop_constraint("licence_type", "licences", type_="check")
    op.execute(
        f"UPDATE licences SET licence_type = 'owner_permission' WHERE licence_type IN ({NEW_TYPES})"  # noqa: S608
    )
    op.create_check_constraint("licence_type", "licences", f"licence_type IN ({OLD_TYPES})")

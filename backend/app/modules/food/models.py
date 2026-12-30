"""Food ordering with Chowdeck (P5, D-129 to D-133).

`food_links`: one Chowdeck link per account. Its OAuth tokens are sealed with
DATA_ENCRYPTION_KEY (AES-GCM); we never see or store Chowdeck passwords.
`food_orders`: orders placed through Afterglow, so the player can show their progress and a
party can be told. Only references, totals and status are kept: no address and no items.
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

# Our own view of a placed order. Chowdeck's own status words are kept beside it.
PAYMENT_STATES = ("pending", "paid", "failed")


class FoodLink(Base):
    __tablename__ = "food_links"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    access_enc: Mapped[str] = mapped_column(Text, nullable=False)
    refresh_enc: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    scope: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    linked_at: Mapped[datetime] = now_column()
    refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class FoodOrder(Base):
    __tablename__ = "food_orders"
    __table_args__ = (
        CheckConstraint("payment IN ('pending', 'paid', 'failed')", name="payment"),
        CheckConstraint("amount_minor >= 0", name="amount"),
        Index("ix_food_orders_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    profile_name: Mapped[str] = mapped_column(String(60), nullable=False)
    title_id: Mapped[str | None] = mapped_column(String(64))
    party_id: Mapped[str | None] = mapped_column(String(24))
    tell_party: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    announced: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The references Chowdeck gave, by the argument names its tools take (e.g. checkout_id).
    refs: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    amount_minor: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    payment: Mapped[str] = mapped_column(String(8), nullable=False, default="pending")
    status: Mapped[str | None] = mapped_column(String(40))
    delivered: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()

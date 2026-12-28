"""Film requests (D3, D-092): what viewers ask for, grouped by the Studio into demand."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

KINDS = ("text", "title")
STATUSES = ("open", "linked", "arrived", "declined")


class FilmRequest(Base):
    """One account's request for one film. Free text ("text") or a title the catalogue has but
    the viewer can't watch where they are ("title"). `demand_key` groups the same film's
    requests: the normalised text, or `title:{id}`. The territory and age ceiling are the ones
    the request was made with: the film "arrives" when it is watchable under them."""

    __tablename__ = "film_requests"
    __table_args__ = (
        UniqueConstraint("user_id", "demand_key"),
        CheckConstraint("kind IN ('text', 'title')", name="kind"),
        CheckConstraint("status IN ('open', 'linked', 'arrived', 'declined')", name="status"),
        Index("ix_film_requests_demand", "demand_key", "created_at"),
        Index("ix_film_requests_linked", "status", "title_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    title_text: Mapped[str] = mapped_column(String(120), nullable=False)
    demand_key: Mapped[str] = mapped_column(String(140), nullable=False)
    year: Mapped[int | None] = mapped_column(SmallInteger)
    note: Mapped[str] = mapped_column(String(280), nullable=False, default="")
    territory: Mapped[str] = mapped_column(String(2), nullable=False)
    ceiling: Mapped[int | None] = mapped_column(SmallInteger)
    title_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="SET NULL")
    )
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open")
    decline_reason: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    created_at: Mapped[datetime] = now_column()
    arrived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

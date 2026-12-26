"""Viewer profiles under an account (spec 11: profiles; kids flag, age ceiling, data mode)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, ForeignKey, SmallInteger, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk


class Profile(Base):
    __tablename__ = "profiles"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(20), nullable=False)
    avatar: Mapped[str] = mapped_column(String(10), nullable=False, default="ember")
    kids: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Movie Circles for this profile: None follows the default (off for kids, D-077).
    circles_enabled: Mapped[bool | None] = mapped_column(Boolean)
    max_age: Mapped[int | None] = mapped_column(SmallInteger)
    data_mode: Mapped[str] = mapped_column(String(10), nullable=False, default="auto")
    preferences: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=lambda: {"genres": [], "countries": [], "languages": []}
    )
    onboarded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = now_column()

    @property
    def circles(self) -> bool:
        return self.circles_enabled if self.circles_enabled is not None else not self.kids

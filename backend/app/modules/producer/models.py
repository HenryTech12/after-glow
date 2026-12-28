"""Demo figures for the producer dashboard (D-090), kept apart from real viewing so they can
never mix with it, or with payouts later (P3). Only the `seed-demo-dashboard` command writes
them, and the dashboard labels every figure from them as demo."""

import uuid
from datetime import date
from typing import Any

from sqlalchemy import Date, Float, ForeignKey, Integer, PrimaryKeyConstraint, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class DemoProducerDay(Base):
    """One demo day of one title, for one account's dashboard."""

    __tablename__ = "demo_producer_days"
    __table_args__ = (PrimaryKeyConstraint("user_id", "title_id", "day"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    plays: Mapped[int] = mapped_column(Integer, nullable=False)
    views: Mapped[int] = mapped_column(Integer, nullable=False)
    watch_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    earnings_kobo: Mapped[int] = mapped_column(Integer, nullable=False)


class DemoProducerTitle(Base):
    """One title's demo audience shape (D-091): completion, retention and places."""

    __tablename__ = "demo_producer_titles"
    __table_args__ = (PrimaryKeyConstraint("user_id", "title_id"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    completion_rate: Mapped[float] = mapped_column(Float, nullable=False)
    # Twenty shares, one per twentieth of the film, falling from 1.
    retention: Mapped[list[float]] = mapped_column(JSONB, nullable=False)
    # [{country, city, share}]: each place's share of the title's views.
    places: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)


class DemoProducerScene(Base):
    """One demo reacted-to scene (10 seconds) of one title on one day, for one account's
    dashboard, so demo top scenes follow the period as real ones do (D-091)."""

    __tablename__ = "demo_producer_scenes"
    __table_args__ = (PrimaryKeyConstraint("user_id", "title_id", "start_sec", "day"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    start_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    reactions: Mapped[int] = mapped_column(Integer, nullable=False)
    emoji: Mapped[str] = mapped_column(String(8), nullable=False)

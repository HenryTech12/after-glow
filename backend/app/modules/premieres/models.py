"""Premieres (P2, D-109): a title's premiere window, the tickets that unlock it, and the seats
a party host buys for their guests."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk


class Premiere(Base):
    """While `starts_at <= now < ends_at` the title plays only with a ticket. Tickets are sold
    from when it is set until it ends; each lasts `access_hours` from purchase (or from the
    start, if bought early)."""

    __tablename__ = "premieres"
    __table_args__ = (
        CheckConstraint("ends_at > starts_at", name="window"),
        CheckConstraint("price_kobo >= 10000", name="price"),
        CheckConstraint("access_hours BETWEEN 1 AND 336", name="access_hours"),
    )

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    price_kobo: Mapped[int] = mapped_column(BigInteger, nullable=False)
    access_hours: Mapped[int] = mapped_column(Integer, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = now_column()


class PartyTicketPack(Base):
    """Seats a host paid for: each member of the party who has no ticket takes one when they
    start the film in the party, until they run out."""

    __tablename__ = "party_ticket_packs"
    __table_args__ = (CheckConstraint("seats BETWEEN 1 AND 50", name="seats"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    party_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("parties.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    payment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("payments.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    seats: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = now_column()


class PremiereTicket(Base):
    __tablename__ = "premiere_tickets"
    __table_args__ = (
        CheckConstraint("source IN ('purchase', 'party')", name="source"),
        CheckConstraint("ends_at > starts_at", name="window"),
        Index("ix_premiere_tickets_holder", "user_id", "title_id", "ends_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    payment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payments.id", ondelete="SET NULL"), index=True
    )
    pack_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("party_ticket_packs.id", ondelete="SET NULL"), index=True
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = now_column()

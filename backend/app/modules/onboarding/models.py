"""Producer onboarding (P1): the open call's applications (D-101), each title's accepted
licence with its declarations (D-102, D-103), and the revenue share offered with it (D-105)."""

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

APPLICATION_STATUSES = ("pending", "approved", "declined", "withdrawn")
APPLICANT_ROLES = ("producer", "director", "distributor", "rights_holder")
RIGHTS_STATEMENTS = ("own_all", "licensed")
MUSIC_BASES = ("original", "licensed", "mixed", "none")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


class ProducerApplication(Base):
    """An answer to the "Submit your film" open call. An editor approves it (the applicant
    becomes a creator) or declines it with a reason. One pending application per account."""

    __tablename__ = "producer_applications"
    __table_args__ = (
        CheckConstraint(_in("status", APPLICATION_STATUSES), name="status"),
        CheckConstraint(_in("applicant_role", APPLICANT_ROLES), name="applicant_role"),
        CheckConstraint(_in("rights_statement", RIGHTS_STATEMENTS), name="rights_statement"),
        CheckConstraint("film_kind IN ('movie', 'series')", name="film_kind"),
        Index(
            "uq_producer_applications_pending",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
        Index("ix_producer_applications_queue", "status", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="pending")
    legal_name: Mapped[str] = mapped_column(String(120), nullable=False)
    company: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    applicant_role: Mapped[str] = mapped_column(String(14), nullable=False)
    country: Mapped[str] = mapped_column(String(2), nullable=False)
    phone: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    website: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    film_title: Mapped[str] = mapped_column(String(120), nullable=False)
    film_kind: Mapped[str] = mapped_column(String(6), nullable=False)
    film_year: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    film_language: Mapped[str] = mapped_column(String(8), nullable=False)
    synopsis: Mapped[str] = mapped_column(String(1000), nullable=False)
    # A private screener the reviewer may watch (Vimeo, Drive...): a link, never a file here.
    screener_url: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    rights_statement: Mapped[str] = mapped_column(String(8), nullable=False)
    note: Mapped[str] = mapped_column(String(1000), nullable=False, default="")
    created_at: Mapped[datetime] = now_column()
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decline_reason: Mapped[str] = mapped_column(String(300), nullable=False, default="")


class LicenceAcceptance(Base):
    """One acceptance of the online licence for one title: the exact text shown, its hash,
    the producer's declarations, and where and when it was accepted. Never edited: a new
    acceptance supersedes the last one (its `superseded_at` is the only column ever set
    later)."""

    __tablename__ = "licence_acceptances"
    __table_args__ = (
        CheckConstraint(_in("music_basis", MUSIC_BASES), name="music_basis"),
        CheckConstraint("cast_consent", name="cast_consent"),
        CheckConstraint("NOT minors OR guardian_consent", name="guardian_consent"),
        CheckConstraint("term_years BETWEEN 1 AND 10", name="term_years"),
        CheckConstraint("revenue_share_bp BETWEEN 0 AND 10000", name="revenue_share_bp"),
        Index(
            "uq_licence_acceptances_current",
            "title_id",
            unique=True,
            postgresql_where=text("superseded_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    agreement_version: Mapped[str] = mapped_column(String(40), nullable=False)
    placeholder: Mapped[bool] = mapped_column(Boolean, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    text_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    licensor: Mapped[str] = mapped_column(String(160), nullable=False)
    signer_name: Mapped[str] = mapped_column(String(120), nullable=False)
    signer_capacity: Mapped[str] = mapped_column(String(120), nullable=False)
    # "worldwide", or the allowed country codes.
    territory_mode: Mapped[str] = mapped_column(String(9), nullable=False)
    territories: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    term_years: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    downloads: Mapped[bool] = mapped_column(Boolean, nullable=False)
    clips: Mapped[bool] = mapped_column(Boolean, nullable=False)
    guest_playback: Mapped[bool] = mapped_column(Boolean, nullable=False)
    translation: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # Music rights (D-103): how the music is cleared, and the licensed tracks if any.
    music_basis: Mapped[str] = mapped_column(String(8), nullable=False)
    music_tracks: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    # Cast consent (D-103): every identifiable performer agreed in writing; under-18s with a
    # parent's or guardian's written consent.
    cast_consent: Mapped[bool] = mapped_column(Boolean, nullable=False)
    minors: Mapped[bool] = mapped_column(Boolean, nullable=False)
    guardian_consent: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # The revenue share agreed (D-105), in basis points of the net revenue attributed to the
    # title (6000 = 60 %), and the day it starts.
    revenue_share_bp: Mapped[int] = mapped_column(Integer, nullable=False)
    revenue_effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    ip: Mapped[str] = mapped_column(String(45), nullable=False)
    user_agent: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    accepted_at: Mapped[datetime] = now_column()
    superseded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RevenueTerms(Base):
    """The revenue share an editor offers for a producer's title before it is accepted (D-105).
    No row: the default share (PRODUCER_REVENUE_SHARE_PCT) from the day of acceptance. An
    acceptance copies the terms it was shown; changing them later makes it outdated."""

    __tablename__ = "title_revenue_terms"
    __table_args__ = (CheckConstraint("share_bp BETWEEN 0 AND 10000", name="share_bp"),)

    title_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    share_bp: Mapped[int] = mapped_column(Integer, nullable=False)
    # None: the day the producer accepts.
    effective_from: Mapped[date | None] = mapped_column(Date)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = now_column()

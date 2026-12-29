"""House and sponsor ads on the free tier (P2, D-111): slots we sell and manage ourselves in
the Studio, and their daily counts for sponsors."""

import uuid
from datetime import date, datetime

from sqlalchemy import (
    ARRAY,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    SmallInteger,
    String,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column

PLACEMENTS = ("preroll", "banner")
EVENTS = ("impression", "click", "skip", "complete")


class Ad(Base):
    """One creative in one placement. A pre-roll is a 16:9 picture card shown before the film
    for `seconds`, skippable after `skip_after`; a banner is a 3:1 picture on the title page and
    Home. Pictures go straight to storage (presigned PUT) and the media edge serves them."""

    __tablename__ = "ads"
    __table_args__ = (
        CheckConstraint("placement IN ('preroll', 'banner')", name="placement"),
        CheckConstraint("status IN ('draft', 'active', 'paused')", name="status"),
        CheckConstraint("weight BETWEEN 1 AND 10", name="weight"),
        CheckConstraint(
            "image_status IN ('none', 'processing', 'ready', 'failed')", name="image_status"
        ),
        CheckConstraint("seconds BETWEEN 3 AND 15", name="seconds"),
        CheckConstraint("skip_after BETWEEN 0 AND 5 AND skip_after <= seconds", name="skip_after"),
    )

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    placement: Mapped[str] = mapped_column(String(8), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    sponsor: Mapped[str] = mapped_column(String(80), nullable=False)
    headline: Mapped[str] = mapped_column(String(90), nullable=False, default="")
    click_url: Mapped[str | None] = mapped_column(String(500))
    # The picture as the edge serves it: ads/{id}/{hash16}, with -{width}.webp sizes. Uploads
    # are converted in the media sandbox first (like episode stills), never served as sent.
    image_key: Mapped[str | None] = mapped_column(String(200))
    image_status: Mapped[str] = mapped_column(String(10), nullable=False, default="none")
    image_error: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    image_pending: Mapped[str | None] = mapped_column(String(200))
    image_request: Mapped[str | None] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="draft")
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    weight: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)
    seconds: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=6)
    skip_after: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=3)
    # Empty: everywhere; else ISO country codes.
    territories: Mapped[list[str]] = mapped_column(ARRAY(String(2)), nullable=False, default=list)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()


class AdStat(Base):
    __tablename__ = "ad_stats"

    ad_id: Mapped[str] = mapped_column(
        String(24), ForeignKey("ads.id", ondelete="CASCADE"), primary_key=True
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    impressions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    clicks: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    skips: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    completes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

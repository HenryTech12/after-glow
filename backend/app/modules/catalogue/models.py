"""The catalogue (spec 11): titles and their metadata, series structure, people and credits,
artwork, trailers, collections, licences with territories, and age ratings per territory.

Title ids are opaque text (`ttl_…`): the placeholder seed keeps the ids the mock API used, and
new titles get random ones. Search folds text with `f_unaccent` (an immutable wrapper around
`unaccent`, created by migration 0004), so "Ọmọ" and "omo" match (D-067).
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Computed,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now_column, uuid_pk

TITLE_KINDS = ("movie", "series")
TITLE_STATUSES = ("draft", "in_review", "scheduled", "published")
QUALITIES = ("SD", "HD", "4K")
# The web app's age labels; "All" is 0. Per-territory labels (title_age_ratings) are free text.
AGE_RATINGS = {"All": 0, "10+": 10, "13+": 13, "16+": 16, "18+": 18}
# D-088: every title is licensed directly from its producer or rights owner. No public-domain
# or Creative Commons titles, and no embedded YouTube content.
LICENCE_TYPES = ("direct_non_exclusive", "direct_exclusive")
TERRITORY_MODES = ("allow", "deny")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class Genre(Base):
    __tablename__ = "genres"

    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)


class Mood(Base):
    __tablename__ = "moods"

    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)


class Country(Base):
    __tablename__ = "countries"

    code: Mapped[str] = mapped_column(String(2), primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)


class Language(Base):
    __tablename__ = "languages"

    code: Mapped[str] = mapped_column(String(8), primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)


class Person(Base):
    __tablename__ = "people"
    id: Mapped[uuid.UUID] = uuid_pk()
    slug: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)


class Title(Base):
    __tablename__ = "titles"
    __table_args__ = (
        CheckConstraint(_in("kind", TITLE_KINDS), name="kind"),
        CheckConstraint(_in("status", TITLE_STATUSES), name="status"),
        CheckConstraint(_in("quality", QUALITIES), name="quality"),
        CheckConstraint("min_age BETWEEN 0 AND 21", name="min_age"),
        Index("ix_titles_search_vector", "search_vector", postgresql_using="gin"),
        Index("ix_titles_status_popularity", "status", text("popularity DESC")),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    slug: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="draft")
    publish_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    year: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    runtime_min: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # The default age rating, used where no territory has its own (title_age_ratings).
    age_rating: Mapped[str] = mapped_column(String(10), nullable=False)
    min_age: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    tagline: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    synopsis: Mapped[str] = mapped_column(Text, nullable=False, default="")
    country: Mapped[str] = mapped_column(ForeignKey("countries.code"), nullable=False)
    original_language: Mapped[str] = mapped_column(ForeignKey("languages.code"), nullable=False)
    quality: Mapped[str] = mapped_column(String(3), nullable=False, default="HD")
    is_new: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Placeholder figures from the seed; plays (Increment 8) and ratings (Increment 11) replace
    # them. New titles start at zero.
    popularity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rating_avg: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    rating_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Playback markers in seconds (Skip intro / recap, "after the credits").
    intro_start: Mapped[int | None] = mapped_column(Integer)
    intro_end: Mapped[int | None] = mapped_column(Integer)
    recap_start: Mapped[int | None] = mapped_column(Integer)
    recap_end: Mapped[int | None] = mapped_column(Integer)
    credits_start: Mapped[int | None] = mapped_column(Integer)
    # When the H.264 ladder was ready (spec 7: published first). Set by the processing pipeline
    # (Increment 7) and, for the placeholder seed, by the seed command (its sample media).
    video_ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The encoded video the title plays (D-071) and what the encoder measured of it. use_alter:
    # media assets reference titles too.
    media_asset_id: Mapped[str | None] = mapped_column(
        ForeignKey("media_assets.id", ondelete="SET NULL", use_alter=True)
    )
    duration_sec: Mapped[float | None] = mapped_column(Float)
    video_width: Mapped[int | None] = mapped_column(Integer)
    video_height: Mapped[int | None] = mapped_column(Integer)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    # Set for creator submissions.
    submitted_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    review_note: Mapped[str | None] = mapped_column(String(500))
    search_vector: Mapped[Any] = mapped_column(
        TSVECTOR,
        Computed("to_tsvector('simple', f_unaccent(lower(title)))", persisted=True),
    )
    created_at: Mapped[datetime] = now_column()
    updated_at: Mapped[datetime] = now_column()


class TitleGenre(Base):
    __tablename__ = "title_genres"

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    genre: Mapped[str] = mapped_column(ForeignKey("genres.slug"), primary_key=True, index=True)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class TitleMood(Base):
    __tablename__ = "title_moods"

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    mood: Mapped[str] = mapped_column(ForeignKey("moods.slug"), primary_key=True, index=True)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class TitleLanguage(Base):
    """Audio and subtitle languages of a title."""

    __tablename__ = "title_languages"
    __table_args__ = (CheckConstraint("kind IN ('audio', 'subtitle')", name="kind"),)

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    kind: Mapped[str] = mapped_column(String(8), primary_key=True)
    language: Mapped[str] = mapped_column(ForeignKey("languages.code"), primary_key=True)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class Season(Base):
    __tablename__ = "seasons"
    __table_args__ = (UniqueConstraint("title_id", "number"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    year: Mapped[int] = mapped_column(SmallInteger, nullable=False)


EPISODE_STATUSES = ("draft", "scheduled", "published")


class Episode(Base):
    __tablename__ = "episodes"
    __table_args__ = (
        UniqueConstraint("season_id", "number"),
        CheckConstraint("status IN ('draft', 'scheduled', 'published')", name="status"),
        CheckConstraint("status <> 'scheduled' OR publish_at IS NOT NULL", name="scheduled_at"),
        Index("ix_episodes_scheduled", "publish_at", postgresql_where=text("status = 'scheduled'")),
        CheckConstraint(
            "still_status IN ('none', 'processing', 'ready', 'failed')", name="still_status"
        ),
        CheckConstraint("still_source IN ('frame', 'upload')", name="still_source"),
    )

    id: Mapped[str] = mapped_column(String(96), primary_key=True)
    season_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("seasons.id", ondelete="CASCADE"), nullable=False
    )
    number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    synopsis: Mapped[str] = mapped_column(Text, nullable=False, default="")
    runtime_min: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # Release (D-079): a draft is never shown to viewers; a scheduled episode is listed as
    # coming and opens at publish_at (the beat scheduler then marks it published).
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="published")
    publish_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The episode's own cut and what the encoder measured of it, as for a film.
    media_asset_id: Mapped[str | None] = mapped_column(
        ForeignKey("media_assets.id", ondelete="SET NULL", use_alter=True)
    )
    duration_sec: Mapped[float | None] = mapped_column(Float)
    video_ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    intro_start: Mapped[int | None] = mapped_column(Integer)
    intro_end: Mapped[int | None] = mapped_column(Integer)
    recap_start: Mapped[int | None] = mapped_column(Integer)
    recap_end: Mapped[int | None] = mapped_column(Integer)
    credits_start: Mapped[int | None] = mapped_column(Integer)
    # The episode's still (P1, D-104): a frame of its own cut or an uploaded image, made into
    # WebP sizes under the public art prefix (`{still_key}-{width}.webp`). A new still is made
    # while the last one stays shown; `still_status` tracks the newest request.
    still_key: Mapped[str | None] = mapped_column(String(160))
    still_source: Mapped[str | None] = mapped_column(String(6))
    still_status: Mapped[str] = mapped_column(String(10), nullable=False, default="none")
    still_error: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    # The newest request (a random id) and what it asked for: "frame:{key}" or "upload:{key}".
    still_request: Mapped[str | None] = mapped_column(String(16))
    still_pending: Mapped[str | None] = mapped_column(String(220))


class Credit(Base):
    __tablename__ = "credits"
    __table_args__ = (
        CheckConstraint("kind IN ('cast', 'crew')", name="kind"),
        Index("ix_credits_title_id", "title_id", "kind", "position"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), nullable=False
    )
    person_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("people.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(4), nullable=False)
    # Character name for cast, job for crew.
    role: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class Artwork(Base):
    """The procedural art a title uses (lib/art): key, scene and subject layers, palette."""

    __tablename__ = "artwork"

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(40), nullable=False)
    kicker: Mapped[str | None] = mapped_column(String(60))
    scene: Mapped[str | None] = mapped_column(String(10))
    subject: Mapped[str | None] = mapped_column(String(10))
    palette: Mapped[str | None] = mapped_column(String(20))


class Trailer(Base):
    __tablename__ = "trailers"

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    # HLS masters per codec: [{codec, url, codecs}]. Trailers are public (no entitlement).
    sources: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)


class Collection(Base):
    """Home placements: the hero and the curated rows (spec 8.3, 8.16)."""

    __tablename__ = "collections"
    __table_args__ = (CheckConstraint("kind IN ('hero', 'row')", name="kind"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    slug: Mapped[str] = mapped_column(String(80), nullable=False, unique=True)
    kind: Mapped[str] = mapped_column(String(4), nullable=False)
    title: Mapped[str] = mapped_column(String(80), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = now_column()


class CollectionItem(Base):
    __tablename__ = "collection_items"

    collection_id: Mapped[str] = mapped_column(
        ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True
    )
    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # Hero only: the kicker badge ("New on Afterglow").
    badge: Mapped[str | None] = mapped_column(String(40))


class Licence(Base):
    """The rights a title is offered under (spec 8.16 rights editor; D-067, D-088).

    A title is visible only inside [starts_at, ends_at), in an allowed territory; publishing
    needs the licence type, its source and proof.
    """

    __tablename__ = "licences"
    __table_args__ = (
        CheckConstraint(_in("licence_type", LICENCE_TYPES), name="licence_type"),
        CheckConstraint(_in("territory_mode", TERRITORY_MODES), name="territory_mode"),
        CheckConstraint("ends_at > starts_at", name="window"),
        Index("ix_licences_ends_at", "ends_at"),
    )

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    licence_type: Mapped[str | None] = mapped_column(String(20))
    # Where the work and its licence come from (a URL or a citation).
    source: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    # Proof of the licence or permission: a URL (stored documents arrive with storage, Inc. 6).
    proof_url: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    owner: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    territory_mode: Mapped[str] = mapped_column(String(5), nullable=False, default="allow")
    tier: Mapped[str] = mapped_column(String(10), nullable=False, default="free")
    # The licence needs DRM (Widevine/FairPlay): such titles play only in the native apps
    # (D-019, docs/NATIVE_LIBVLC.md) and are never offered as PWA downloads.
    drm_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    downloads: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    clips: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    live_commentary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    guest_playback: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    translation: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = now_column()


class LicenceTerritory(Base):
    __tablename__ = "licence_territories"

    title_id: Mapped[str] = mapped_column(
        ForeignKey("licences.title_id", ondelete="CASCADE"), primary_key=True
    )
    country: Mapped[str] = mapped_column(String(2), primary_key=True)


class TitleAgeRating(Base):
    """A territory's own rating for a title (e.g. NG "15", GB "12A"), with its minimum age."""

    __tablename__ = "title_age_ratings"
    __table_args__ = (CheckConstraint("min_age BETWEEN 0 AND 21", name="min_age"),)

    title_id: Mapped[str] = mapped_column(
        ForeignKey("titles.id", ondelete="CASCADE"), primary_key=True
    )
    territory: Mapped[str] = mapped_column(String(2), primary_key=True)
    label: Mapped[str] = mapped_column(String(12), nullable=False)
    min_age: Mapped[int] = mapped_column(SmallInteger, nullable=False)


# Trigram indexes on folded text, for typo- and accent-tolerant search.
Index(
    "ix_titles_title_trgm",
    func.f_unaccent(func.lower(Title.title)).label("title_folded"),
    postgresql_using="gin",
    postgresql_ops={"title_folded": "gin_trgm_ops"},
)
Index(
    "ix_people_name_trgm",
    func.f_unaccent(func.lower(Person.name)).label("name_folded"),
    postgresql_using="gin",
    postgresql_ops={"name_folded": "gin_trgm_ops"},
)

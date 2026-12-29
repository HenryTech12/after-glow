"""Studio catalogue contract (frontend/lib/api/types.ts: StudioTitle, TitleRights,
StudioCollection, ExpiringLicence)."""

import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field

from app.core.validation import fail
from app.modules.catalogue.models import AGE_RATINGS, LICENCE_TYPES

LicenceType = Literal["direct_non_exclusive", "direct_exclusive"]
assert set(LicenceType.__args__) == set(LICENCE_TYPES)  # type: ignore[attr-defined]
TitleStatus = Literal["draft", "in_review", "scheduled", "published"]

_COUNTRY = re.compile(r"^[A-Z]{2}$")


def _country(value: str) -> str:
    code = value.strip().upper()
    if not _COUNTRY.match(code):
        raise fail("Use two-letter country codes, like NG or GB.")
    return code


def _url(value: str) -> str:
    text = value.strip()
    if text and not re.match(r"^https?://[^\s/$.?#][^\s]*$", text, re.IGNORECASE):
        raise fail("Enter a link that starts with https://")
    return text


def _age(value: str) -> str:
    if value not in AGE_RATINGS:
        raise fail("Choose an age rating.")
    return value


Country = Annotated[str, AfterValidator(_country)]


class Markers(BaseModel):
    intro: tuple[int, int] | None = None
    recap: tuple[int, int] | None = None
    credits_start: int | None = None


class EpisodeStill(BaseModel):
    """An episode's still (D-104): the current picture, if any, and the newest request's
    state (a new still is being made, or could not be)."""

    status: Literal["none", "processing", "ready", "failed"]
    source: Literal["frame", "upload"] | None
    src: str | None
    srcset: str | None
    error: str


class StudioEpisode(BaseModel):
    id: Annotated[str, Field(max_length=96)] | None = None
    number: Annotated[int, Field(ge=1, le=999)]
    title: Annotated[str, Field(max_length=160)]
    runtime_min: Annotated[int, Field(ge=0, le=600)]
    # What viewers read beside the episode (D-104); left out, the episode keeps its own.
    synopsis: Annotated[str, Field(max_length=600)] | None = None
    # Skip intro / recap and credits for this episode; left out, an episode keeps its own.
    markers: Markers | None = None


class StudioSeason(BaseModel):
    number: Annotated[int, Field(ge=1, le=99)]
    episodes: Annotated[list[StudioEpisode], Field(max_length=200)]


EpisodeStatus = Literal["draft", "scheduled", "published"]


class StudioEpisodeOut(StudioEpisode):
    id: str
    markers: Markers
    # Release (D-079): what viewers see of the episode.
    status: EpisodeStatus
    publish_at: datetime | None
    # Its own cut: none uploaded, processing, failed, or ready to play.
    video: Literal["none", "processing", "failed", "ready"]
    # Its latest upload's processing job, for the Studio's progress view.
    job_id: str | None
    duration_sec: float | None
    synopsis: str
    still: EpisodeStill


class StudioSeasonOut(BaseModel):
    number: int
    episodes: list[StudioEpisodeOut]


class EpisodeReleaseIn(BaseModel):
    status: EpisodeStatus
    publish_at: datetime | None = None


class StudioCredit(BaseModel):
    name: Annotated[str, Field(max_length=120)]
    role: Annotated[str, Field(max_length=120)]


class ArtworkIn(BaseModel):
    key: Annotated[str, Field(max_length=40)]
    kicker: Annotated[str, Field(max_length=60)] | None = None
    scene: Literal["hills", "city", "sea", "neon", "desert", "forest"] | None = None
    subject: Literal["lone", "pair", "rider", "dancer", "crowd"] | None = None
    palette: Annotated[str, Field(max_length=20)] | None = None


class AgeRatingIn(BaseModel):
    territory: Country
    label: Annotated[str, Field(min_length=1, max_length=12)]
    min_age: Annotated[int, Field(ge=0, le=21)]


class TitleRights(BaseModel):
    licence_type: LicenceType | None
    licence_source: Annotated[str, Field(max_length=500)]
    licence_proof_url: Annotated[str, Field(max_length=500), AfterValidator(_url)]
    owner: Annotated[str, Field(max_length=160)]
    starts_at: datetime
    ends_at: datetime
    territory_mode: Literal["allow", "deny"]
    territories: Annotated[list[Country], Field(max_length=250)]
    tier: Literal["free"] = "free"
    drm_required: bool
    downloads: bool
    clips: bool
    live_commentary: bool
    guest_playback: bool
    translation: bool
    age_ratings: Annotated[list[AgeRatingIn], Field(max_length=250)]


class StudioTitle(BaseModel):
    id: str
    slug: str
    title: str
    kind: Literal["movie", "series"]
    status: TitleStatus
    publish_at: datetime | None
    year: int
    runtime_min: int
    age_rating: str
    tagline: str
    synopsis: str
    genres: list[str]
    country: str
    original_language: str
    audio_languages: list[str]
    subtitle_languages: list[str]
    markers: Markers
    seasons: list[StudioSeasonOut]
    cast: list[StudioCredit]
    crew: list[StudioCredit]
    rights: TitleRights
    artwork: ArtworkIn
    # Uploads arrive in Increment 6; until then no title has a processing job here.
    job_id: str | None
    created_by: str
    submitted_by: str | None
    review_note: str | None
    updated_at: datetime
    # What stops publishing right now, in words (D-088: the Studio shows what is missing).
    publish_blockers: list[str]
    # The online licence (P1, D-102): accepted for the current text, an older one, or none.
    agreement: Literal["none", "current", "outdated"]


class StudioTitles(BaseModel):
    items: list[StudioTitle]


class TitleCreate(BaseModel):
    title: Annotated[str, Field(max_length=200)]
    kind: Literal["movie", "series"] = "movie"


class TitlePatch(BaseModel):
    title: Annotated[str, Field(max_length=200)] | None = None
    year: int | None = None
    runtime_min: int | None = None
    age_rating: Annotated[str, AfterValidator(_age)] | None = None
    tagline: Annotated[str, Field(max_length=200)] | None = None
    synopsis: Annotated[str, Field(max_length=5000)] | None = None
    genres: Annotated[list[str], Field(max_length=10)] | None = None
    country: Country | None = None
    original_language: Annotated[str, Field(max_length=8)] | None = None
    audio_languages: Annotated[list[str], Field(max_length=20)] | None = None
    subtitle_languages: Annotated[list[str], Field(max_length=60)] | None = None
    markers: Markers | None = None
    seasons: Annotated[list[StudioSeason], Field(max_length=50)] | None = None
    cast: Annotated[list[StudioCredit], Field(max_length=100)] | None = None
    crew: Annotated[list[StudioCredit], Field(max_length=100)] | None = None
    artwork: ArtworkIn | None = None


class StatusIn(BaseModel):
    status: TitleStatus
    note: Annotated[str, Field(max_length=500)] | None = None
    publish_at: datetime | None = None


class StudioCollection(BaseModel):
    id: str
    kind: Literal["hero", "row"]
    title: str
    title_ids: list[str]
    starts_at: datetime | None
    ends_at: datetime | None


class StudioCollections(BaseModel):
    items: list[StudioCollection]


class CollectionPatch(BaseModel):
    title: Annotated[str, Field(max_length=80)] | None = None
    title_ids: Annotated[list[str], Field(max_length=60)] | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None


class MoveIn(BaseModel):
    dir: Literal["up", "down"]


class ExpiringLicence(BaseModel):
    title_id: str
    title: str
    status: TitleStatus
    ends_at: datetime
    days_left: int


class ExpiringLicences(BaseModel):
    items: list[ExpiringLicence]

"""Catalogue responses: the contract in frontend/lib/api/types.ts (TitleSummary, TitleDetail,
HomeFeed, Facets, SearchResults...), field for field."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

TitleKind = Literal["movie", "series"]
SortOrder = Literal["popular", "newest", "rating", "title"]


class NamedRef(BaseModel):
    slug: str
    name: str


class ArtworkOut(BaseModel):
    key: str
    kicker: str | None = None
    scene: str | None = None
    subject: str | None = None
    palette: str | None = None


class TitleSummary(BaseModel):
    id: str
    slug: str
    title: str
    kind: TitleKind
    year: int
    runtime_min: int
    seasons_count: int | None
    # The rating that applies in the viewer's territory.
    age_rating: str
    rating: float
    rating_count: int
    genres: list[NamedRef]
    country: str
    original_language: str
    audio_languages: list[str]
    subtitle_languages: list[str]
    auto_translate: bool
    moods: list[str]
    synopsis: str
    quality: Literal["SD", "HD", "4K"]
    is_new: bool
    guest_playback_allowed: bool
    # Offered as a PWA download: the licence allows downloads and needs no DRM (spec 8.13).
    downloads_allowed: bool
    clips_allowed: bool
    artwork: ArtworkOut


class CreditOut(BaseModel):
    person: NamedRef
    role: str


class EpisodeOut(BaseModel):
    id: str
    number: int
    title: str
    synopsis: str
    runtime_min: int
    # The episode's still (D-104): 16:9 WebP at 320, 640 and 1280 wide, or none.
    still: str | None = None
    still_srcset: str | None = None
    # Set while the episode is scheduled and not yet out: when it opens (D-079).
    releases_at: datetime | None = None


class SeasonOut(BaseModel):
    number: int
    year: int
    episodes: list[EpisodeOut]


class ReactionPeak(BaseModel):
    at: float
    kind: Literal["gasp", "laugh", "cry", "cheer"]


class PlaybackSource(BaseModel):
    codec: Literal["h264", "av1"]
    url: str
    codecs: str


class TrailerOut(BaseModel):
    duration_sec: int
    sources: list[PlaybackSource]


class Availability(BaseModel):
    regions: str
    downloads: bool
    clips: bool
    # The licence needs DRM: plays in the native apps only, never offered offline in the PWA.
    drm_required: bool


class TitleDetail(TitleSummary):
    tagline: str
    cast: list[CreditOut]
    crew: list[CreditOut]
    seasons: list[SeasonOut]
    # From viewer reactions (Movie Circles, Increment 9): empty until there are some.
    reaction_heat: list[float]
    reaction_peaks: list[ReactionPeak]
    trailer: TrailerOut | None
    availability: Availability


class TitlePage(BaseModel):
    items: list[TitleSummary]
    next_cursor: str | None


class HeroEntry(BaseModel):
    title: TitleSummary
    badge: str
    # Live viewers (realtime presence, Increment 9); 0 until then, and the web app hides 0.
    watching_now: int


class RankedTitle(BaseModel):
    rank: int
    title: TitleSummary


class Top10(BaseModel):
    country: str
    country_name: str
    items: list[RankedTitle]


class Moment(BaseModel):
    id: str
    title: TitleSummary
    at_sec: int
    live_count: int
    reaction_level: float


class CollectionOut(BaseModel):
    slug: str
    title: str
    items: list[TitleSummary]


class HomeFeed(BaseModel):
    hero: list[HeroEntry]
    top10: Top10
    # Live scenes from Movie Circles (Increment 9): empty until then.
    moments: list[Moment]
    rows: list[CollectionOut]


class CountryRef(BaseModel):
    code: str
    name: str


class YearRange(BaseModel):
    min: int
    max: int


class Facets(BaseModel):
    genres: list[NamedRef]
    countries: list[CountryRef]
    languages: list[CountryRef]
    moods: list[NamedRef]
    years: YearRange


class TitleHit(BaseModel):
    type: Literal["title"] = "title"
    title: TitleSummary
    score: float


class PersonHit(BaseModel):
    type: Literal["person"] = "person"
    person: NamedRef
    known_for: list[str]
    score: float


class GenreHit(BaseModel):
    type: Literal["genre"] = "genre"
    genre: NamedRef
    score: float


class MoodHit(BaseModel):
    type: Literal["mood"] = "mood"
    mood: NamedRef
    score: float


SearchHit = Annotated[TitleHit | PersonHit | GenreHit | MoodHit, Field(discriminator="type")]


class SearchResults(BaseModel):
    query: str
    items: list[SearchHit]
    close_matches: bool


class PopularQuery(BaseModel):
    query: str


class PopularSearches(BaseModel):
    items: list[PopularQuery]

"""A profile's library, as the web app keeps it on the device too (types.ts Library)."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

TitleId = Annotated[str, Field(min_length=1, max_length=64)]

MAX_WATCHLIST = 500
MAX_PROGRESS = 100


class WatchlistItemIO(BaseModel):
    id: TitleId
    added_at: datetime


class EpisodeRef(BaseModel):
    id: Annotated[str, Field(max_length=64)]
    season: Annotated[int, Field(ge=0, le=1000)]
    number: Annotated[int, Field(ge=0, le=10000)]
    title: Annotated[str, Field(max_length=200)]


class EpisodeProgress(BaseModel):
    position_sec: Annotated[float, Field(ge=0)]
    duration_sec: Annotated[float, Field(ge=0)]
    finished: bool


class ProgressRecordIO(BaseModel):
    title_id: TitleId
    slug: Annotated[str, Field(max_length=120)]
    kind: Literal["movie", "series"]
    episode: EpisodeRef | None
    next_episode: EpisodeRef | None
    position_sec: Annotated[float, Field(ge=0)]
    duration_sec: Annotated[float, Field(ge=0)]
    finished: bool
    updated_at: datetime
    episodes: Annotated[dict[str, EpisodeProgress], Field(max_length=2000)]


class Library(BaseModel):
    watchlist: list[WatchlistItemIO]
    progress: list[ProgressRecordIO]


class WatchlistPut(BaseModel):
    # Entries that are not valid items are skipped, as on the device (see service.lenient_guest).
    items: Annotated[list[Any], Field(max_length=MAX_WATCHLIST * 2)]

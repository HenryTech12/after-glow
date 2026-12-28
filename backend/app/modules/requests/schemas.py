"""Film requests API shapes (D-092)."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

Status = Literal["open", "linked", "arrived", "declined"]


class FilmRequestIn(BaseModel):
    """Either the film's name as the viewer remembers it, or a title the catalogue has that
    they can't watch where they are."""

    title_text: Annotated[str | None, Field(max_length=120)] = None
    title_id: Annotated[str | None, Field(max_length=64)] = None
    year: Annotated[int | None, Field(ge=1888, le=2100)] = None
    note: Annotated[str, Field(max_length=280)] = ""

    @model_validator(mode="after")
    def _one_film(self) -> "FilmRequestIn":
        text = (self.title_text or "").strip()
        if bool(text) == bool(self.title_id):
            raise ValueError("Give the film's name or a title, not both.")
        if self.title_text is not None and len(text) < 2:
            raise ValueError("Give the film's name.")
        return self


class RequestedTitle(BaseModel):
    id: str
    slug: str
    title: str


class FilmRequestOut(BaseModel):
    id: str
    kind: Literal["text", "title"]
    title_text: str
    year: int | None
    note: str
    # open: waiting; linked: the Studio found it and it is on its way (the title is not named
    # until it arrives); arrived: watchable for you, `title` set; declined: not planned.
    status: Status
    decline_reason: str
    title: RequestedTitle | None
    created_at: str
    arrived_at: str | None
    # Only on POST /requests: true when this account had asked for the film already (200).
    already_requested: bool = False


class FilmRequests(BaseModel):
    items: list[FilmRequestOut]


class DemandCountry(BaseModel):
    country: str
    requests: int


class DemandTitle(BaseModel):
    id: str
    slug: str
    title: str
    status: str


class DemandGroup(BaseModel):
    """Every request for one film, without who made them."""

    key: str
    label: str
    kind: Literal["text", "title"]
    status: Literal["open", "linked", "declined"]
    decline_reason: str
    requests: int
    in_period: int
    arrived: int
    first_at: str
    last_at: str
    years: list[int]
    countries: list[DemandCountry]
    # The latest notes, already through the community filter.
    notes: list[str]
    title: DemandTitle | None
    # Catalogue titles whose name is close, for open groups.
    suggestions: list[DemandTitle]


class DemandTotals(BaseModel):
    requests: int
    in_period: int
    groups: int
    open: int
    linked: int
    declined: int
    arrived: int


class DemandDashboard(BaseModel):
    days: int | None
    totals: DemandTotals
    groups: list[DemandGroup]


class DemandLinkIn(BaseModel):
    key: Annotated[str, Field(min_length=1, max_length=140)]
    title_id: Annotated[str, Field(min_length=1, max_length=64)]


class DemandDeclineIn(BaseModel):
    key: Annotated[str, Field(min_length=1, max_length=140)]
    reason: Annotated[str, Field(min_length=2, max_length=200)]


class DemandKeyIn(BaseModel):
    key: Annotated[str, Field(min_length=1, max_length=140)]

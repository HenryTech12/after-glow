from typing import Literal

from pydantic import BaseModel, Field

from app.modules.catalogue.schemas import TitleSummary


class GlowConstraints(BaseModel):
    max_minutes: int | None = Field(default=None, ge=20, le=600)
    language: str | None = Field(default=None, max_length=8)
    group_size: int | None = Field(default=None, ge=2, le=20)


class GlowIn(BaseModel):
    text: str = Field(default="", max_length=500)
    mood: str | None = Field(default=None, max_length=20)
    constraints: GlowConstraints = Field(default_factory=GlowConstraints)


class GlowIntentOut(BaseModel):
    kind: Literal["mood", "remembered", "group", "request", "unclear"]
    moods: list[str]
    genres: list[str]
    countries: list[str]
    language: str | None
    max_minutes: int | None
    group_size: int | None
    family: bool
    # How Glow answered: Nigerian English ("en") or Pidgin ("pcm"), matching the person.
    style: Literal["en", "pcm"]


class GlowPick(BaseModel):
    title: TitleSummary
    why: str


class GlowOut(BaseModel):
    reply: str
    intent: GlowIntentOut
    picks: list[GlowPick]
    # "model": the language model chose, checked against the catalogue. "catalogue": the rules
    # and catalogue search answered (no model, the model was slow or down, or over budget).
    # "refused": an off-topic request or an attempt to change Glow's rules.
    source: Literal["model", "catalogue", "refused"]
    # The viewer may start a watch party from a pick: an account, on a profile that isn't kids.
    can_start_party: bool

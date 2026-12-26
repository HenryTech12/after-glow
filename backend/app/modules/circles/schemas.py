"""Movie Circles API shapes (spec 8.8, 14): the same contract as the web app's mock."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

Thread = Literal["scene", "after_credits"]
Visibility = Literal["private", "anonymous", "public"]
ReportReason = Literal["spoiler", "abuse", "spam", "other"]
REACTIONS = ("🔥", "😂", "😭", "😱", "❤️", "👏")


class AuthorOut(BaseModel):
    # An opaque id per author (not the account id): stable, so a viewer can tell comments by
    # the same person apart, and says nothing about the account.
    id: str
    name: str
    avatar: str


class CircleCommentOut(BaseModel):
    id: str
    title_id: str
    episode_id: str | None
    thread: Thread
    movie_time_sec: float
    author: AuthorOut | None
    visibility: Visibility
    mine: bool
    text: str
    spoiler: bool
    likes: int
    liked: bool
    top: bool
    created_at: str


class ReactionCount(BaseModel):
    emoji: str
    count: int


class CircleWindowOut(BaseModel):
    items: list[CircleCommentOut]
    hidden_after: int
    viewers: int
    reactions: list[ReactionCount]
    # The viewer finished the film: "After the credits" and "Show all" are open to them.
    finished: bool
    # The circle's newest realtime event: subscribe or poll from here (D-077).
    last_event_id: str


class CommentIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]
    movie_time_sec: Annotated[float, Field(ge=0, le=86_400)]
    spoiler: bool = False
    thread: Thread = "scene"
    episode_id: Annotated[str | None, Field(max_length=96)] = None


class LikeOut(BaseModel):
    likes: int
    liked: bool


class ReactionsIn(BaseModel):
    counts: dict[str, Annotated[int, Field(ge=0, le=20)]]
    at_sec: Annotated[float, Field(ge=0, le=86_400)] = 0
    episode_id: Annotated[str | None, Field(max_length=96)] = None


class ReportIn(BaseModel):
    reason: ReportReason
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""


class BlockOut(BaseModel):
    id: str
    name: str
    blocked_at: str


class BlockList(BaseModel):
    items: list[BlockOut]


class EventOut(BaseModel):
    id: str
    event: dict[str, object]


class EventsOut(BaseModel):
    events: list[EventOut]
    last_event_id: str
    # Events were missed beyond the kept backlog: reload the window, then poll from here.
    gap: bool
    viewers: int


class ExportedComment(BaseModel):
    """One of the account's own comments, in the account export."""

    id: str
    title_id: str
    episode_id: str | None
    thread: str
    movie_time_sec: float
    visibility: str
    text: str
    spoiler: bool
    status: str
    created_at: str


class CircleExport(BaseModel):
    comments: list[ExportedComment]
    blocked: list[BlockOut]

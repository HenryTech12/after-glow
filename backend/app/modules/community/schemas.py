"""Community request and response bodies. Field names follow the web's types (lib/api/types.ts:
Group, GroupMember, GroupPost, Poll, Debate, DebateReply, GroupWatchItem, MyReview, Review)."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.modules.catalogue.schemas import ArtworkOut

Role = Literal["owner", "admin", "member"]
Side = Literal["agree", "disagree"]
Reason = Literal["spoiler", "harassment", "hate", "spam", "other"]
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


class PersonOut(BaseModel):
    """Someone as other people see them: an opaque id, never the account's."""

    id: str
    name: str
    avatar: str


class FollowedPerson(PersonOut):
    following: bool


class People(BaseModel):
    items: list[FollowedPerson]


class Safety(BaseModel):
    blocked: list[PersonOut]
    muted: list[PersonOut]


class CardTitle(BaseModel):
    id: str
    slug: str
    title: str
    artwork: ArtworkOut
    is_new: bool
    rating: float


class PostTitle(CardTitle):
    year: int
    runtime_min: int


class GroupOut(BaseModel):
    id: str
    name: str
    description: str
    visibility: Literal["public", "private"]
    role: Role | None
    members_count: int
    members_preview: list[PersonOut]
    cover: CardTitle
    invite_path: str | None
    created_at: datetime


class Groups(BaseModel):
    items: list[GroupOut]


class GroupIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=60)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=280)] = ""
    visibility: Literal["public", "private"] = "private"
    cover_title_id: Annotated[str, StringConstraints(max_length=64)] | None = None


class JoinIn(BaseModel):
    token: Annotated[str, StringConstraints(max_length=64)] | None = None


class MemberOut(PersonOut):
    role: Role
    you: bool


class Members(BaseModel):
    items: list[MemberOut]


class RoleIn(BaseModel):
    role: Role


class PollOption(BaseModel):
    id: str
    label: str
    votes: int


class PollOut(BaseModel):
    question: str
    options: list[PollOption]
    my_vote: str | None
    total: int


class ReplyCounts(BaseModel):
    agree: int
    disagree: int


class DebateOut(BaseModel):
    take: str
    agree: int
    disagree: int
    my_side: Side | None
    replies: ReplyCounts


class PostOut(BaseModel):
    id: str
    group_id: str
    author: PersonOut
    mine: bool
    created_at: datetime
    spoiler: bool
    kind: Literal["message", "title", "poll", "debate"]
    text: str
    title: PostTitle | None = None
    poll: PollOut | None = None
    debate: DebateOut | None = None
    # The viewer muted the author: shown folded (D-138).
    folded: bool = False


class Posts(BaseModel):
    items: list[PostOut]
    # The group channel's newest event when the list was read: live updates (or the polling
    # fallback) start after it, so nothing between is lost or sent twice.
    last_event_id: str


class PostIn(BaseModel):
    kind: Literal["message", "title", "poll", "debate"] = "message"
    text: Text = ""
    spoiler: bool = False
    title_id: Annotated[str, StringConstraints(max_length=64)] | None = None
    question: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""
    options: Annotated[
        list[Annotated[str, StringConstraints(max_length=80)]], Field(max_length=6)
    ] = []
    take: Annotated[str, StringConstraints(strip_whitespace=True, max_length=280)] = ""


class VoteIn(BaseModel):
    option: Annotated[str, StringConstraints(min_length=1, max_length=1)]


class SideIn(BaseModel):
    side: Side


class ReplyIn(BaseModel):
    side: Side
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class ReplyOut(BaseModel):
    id: str
    side: Side
    author: PersonOut
    text: str
    created_at: datetime


class Replies(BaseModel):
    items: list[ReplyOut]


class WatchItemOut(BaseModel):
    title: CardTitle
    added_by: str
    added_at: datetime


class Watchlist(BaseModel):
    items: list[WatchItemOut]


class ReviewOut(BaseModel):
    id: str
    author: str
    rating: int
    body: str
    spoiler: bool
    created_at: datetime


class Reviews(BaseModel):
    items: list[ReviewOut]
    next_cursor: str | None


class MyReview(BaseModel):
    rating: int | None
    review: ReviewOut | None


class RatingIn(BaseModel):
    rating: Annotated[int, Field(ge=1, le=5)]


class ReviewIn(BaseModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=2000)]
    spoiler: bool = False


class ReportTarget(BaseModel):
    kind: Literal["post", "reply", "review", "person"]
    id: Annotated[str, StringConstraints(min_length=1, max_length=40)]


class ReportIn(BaseModel):
    target: ReportTarget
    reason: Reason
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""


class ReportCreated(BaseModel):
    id: str


class ModerationReport(BaseModel):
    """A report in the Studio queue. Moderators see what was reported, not who reported it."""

    id: str
    target: ReportTarget
    reason: Reason
    note: str
    excerpt: str
    status: Literal["open", "removed", "dismissed"]
    created_at: datetime


class ModerationReports(BaseModel):
    items: list[ModerationReport]


class ModerateIn(BaseModel):
    action: Literal["remove", "dismiss"]

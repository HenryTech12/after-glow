"""Watch party API shapes. They mirror the web app's types (frontend/lib/api/types.ts)."""

from typing import Literal

from pydantic import BaseModel, Field

from app.modules.catalogue.schemas import ArtworkOut

PartyRole = Literal["host", "member", "invited", "pending"]
PartyStatus = Literal["scheduled", "live", "ended", "cancelled"]
PartyTab = Literal["invites", "live", "upcoming", "hosting", "past"]
ReportReason = Literal["spoiler", "abuse", "spam", "other"]
REACTIONS = ("🔥", "😂", "😭", "😱", "❤️", "👏")


class Person(BaseModel):
    """Someone in or invited to a party: a display name and avatar, never an email or an
    account id. `id` is opaque and only means something to the server."""

    id: str
    name: str
    avatar: str
    following: bool = False


class PartyTitle(BaseModel):
    id: str
    slug: str
    title: str
    artwork: ArtworkOut
    is_new: bool
    rating: float
    runtime_min: int
    kind: str
    age_rating: str


class PartyPlayback(BaseModel):
    position_sec: float
    playing: bool
    updated_at: str


class ReactionCount(BaseModel):
    emoji: str
    count: int


class Highlight(BaseModel):
    author: Person
    text: str


class PartyRecap(BaseModel):
    attendees: list[Person]
    top_reactions: list[ReactionCount]
    highlights: list[Highlight]
    peak_moment_sec: int


class CallInfo(BaseModel):
    """What the room needs to know about the call layer before asking for a token."""

    available: bool
    # Why there is no call for this viewer: KIDS_PROFILE, CALL_OFF.
    reason: str | None
    video_slots: int


class PartyOut(BaseModel):
    id: str
    title: PartyTitle
    episode_id: str | None
    host: Person
    role: PartyRole
    status: PartyStatus
    starts_at: str
    ends_at: str
    members: list[Person]
    invited: list[Person]
    requests: list[Person]
    muted: list[str]
    locked: bool
    approve_code_joins: bool
    shared_control: bool
    code: str | None
    code_expires_at: str | None
    playback: PartyPlayback
    server_time: str
    eligible: bool
    ineligible_reason: str | None
    reminder: bool
    recap: PartyRecap | None
    max_members: int
    me: str | None
    # The viewer was invited by someone they don't follow: shown under Party requests.
    request: bool = False
    call: CallInfo


class PartyList(BaseModel):
    items: list[PartyOut]


class PartyHome(BaseModel):
    live: list[PartyOut]
    invite: PartyOut | None


class PeopleList(BaseModel):
    items: list[Person]


class Invitees(BaseModel):
    people: list[str] = Field(default_factory=list, max_length=30)
    emails: list[str] = Field(default_factory=list, max_length=10)
    # Invite the other profiles on the host's own account (the only way kids join a party).
    household: bool = False


class PartyIn(Invitees):
    title_id: str = Field(min_length=1, max_length=120)
    episode_id: str | None = Field(default=None, max_length=96)
    starts_at: str | None = None
    max_members: int | None = Field(default=None, ge=2, le=50)
    # A party for a group (spec 8.10): every other member is invited, as people the host is
    # related to (D-138). Members still join by accepting or with the code.
    group_id: str | None = Field(default=None, max_length=24)


class PartyPatch(BaseModel):
    locked: bool | None = None
    approve_code_joins: bool | None = None
    shared_control: bool | None = None
    starts_at: str | None = None


class JoinIn(BaseModel):
    code: str = Field(min_length=1, max_length=40)


class JoinOut(BaseModel):
    party: PartyOut
    status: Literal["joined", "pending"]


class ReminderIn(BaseModel):
    on: bool = True


class TransferIn(BaseModel):
    member_id: str = Field(min_length=3, max_length=40)


class MuteIn(BaseModel):
    muted: bool


class PlaybackIn(BaseModel):
    position_sec: float = Field(ge=0, le=86_400)
    playing: bool


class ReplyTo(BaseModel):
    id: str
    author: str
    text: str


class PartyMessageOut(BaseModel):
    id: str
    party_id: str
    kind: Literal["chat", "system"]
    author: Person | None
    text: str
    reply_to: ReplyTo | None
    created_at: str
    mine: bool = False


class MessageList(BaseModel):
    items: list[PartyMessageOut]


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    reply_to: str | None = Field(default=None, max_length=32)


class MessageReportIn(BaseModel):
    reason: ReportReason
    note: str = Field(default="", max_length=200)


class ReactionIn(BaseModel):
    emoji: str = Field(min_length=1, max_length=8)


class CallTokenOut(BaseModel):
    url: str
    token: str
    room: str
    identity: str
    # Whether this person may publish camera video now (the room's camera slots).
    can_video: bool
    expires_at: str


class CallMuteIn(BaseModel):
    member_id: str = Field(min_length=3, max_length=40)
    track: Literal["audio", "video"] = "audio"

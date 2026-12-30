from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Platform = Literal["youtube", "telegram", "facebook", "tiktok", "website"]
CaseStatus = Literal["new", "reviewing", "notice_sent", "removed", "rejected", "dismissed"]


# Leak trace (D-123)
class TraceIn(BaseModel):
    code: str = Field(min_length=4, max_length=20)


class TraceSession(BaseModel):
    id: str
    device: str
    territory: str
    # A keyed hash of the network (D-115): it matches other sessions from the same network,
    # but is not an IP address.
    network_hash: str | None
    party_id: str | None
    started_at: datetime | None
    last_seen_at: datetime | None
    ended_at: datetime | None
    played_seconds: float | None


class TraceAccount(BaseModel):
    id: str
    email: str
    display_name: str
    created_at: datetime
    suspended_at: datetime | None
    suspended_reason: str | None
    premiere_blocked: bool
    watermarked_sessions: int


class TraceOut(BaseModel):
    code: str
    issued_at: datetime
    reason: Literal["premiere", "producer"]
    title_id: str
    title: str
    episode_id: str | None
    session: TraceSession
    # None for a guest session: then only the device and network hash are known.
    account: TraceAccount | None


class AccountActionIn(BaseModel):
    block_premieres: bool = True
    suspend: bool = True
    reason: str = Field(min_length=3, max_length=300)
    # The watermark code that led here, for the audit log.
    code: str | None = Field(default=None, max_length=20)


class AccountLiftIn(BaseModel):
    premieres: bool = False
    suspension: bool = False
    note: str = Field(default="", max_length=300)


# Title protection (D-122)
class TitleProtectionIn(BaseModel):
    watermark_always: bool


class TitleProtectionOut(BaseModel):
    title_id: str
    watermark_always: bool
    updated_at: datetime | None


# Reports and takedowns (D-124, D-125)
class PiracyReportIn(BaseModel):
    title_id: str = Field(min_length=1, max_length=64)
    url: str = Field(min_length=8, max_length=2000)
    platform: Platform | None = None
    note: str = Field(default="", max_length=500)


class PiracyReportOut(BaseModel):
    received: bool = True
    platform: Platform


class TakedownRequestIn(BaseModel):
    title_id: str = Field(min_length=1, max_length=64)
    url: str = Field(min_length=8, max_length=2000)
    platform: Platform | None = None
    note: str = Field(default="", max_length=2000)


class TakedownCaseOut(BaseModel):
    id: str
    title_id: str
    title: str
    platform: Platform
    url: str
    status: CaseStatus
    source: Literal["viewer", "producer", "monitor", "staff"]
    reports: int
    created_at: datetime
    updated_at: datetime
    notice_sent_at: datetime | None
    removed_at: datetime | None
    closed_at: datetime | None


class TakedownEventOut(BaseModel):
    kind: Literal["opened", "reported", "status", "note", "notice"]
    status: CaseStatus | None
    note: str
    actor: str | None
    at: datetime


class TakedownDetailOut(TakedownCaseOut):
    events: list[TakedownEventOut]
    # Staff may change the status; the title's producer may follow and add notes.
    can_manage: bool


class TakedownPage(BaseModel):
    items: list[TakedownCaseOut]
    next_cursor: str | None
    counts: dict[str, int]


class TakedownStatusIn(BaseModel):
    status: CaseStatus
    note: str = Field(default="", max_length=2000)


class TakedownNoteIn(BaseModel):
    note: str = Field(min_length=1, max_length=2000)


class NoticeOut(BaseModel):
    platform: Platform
    subject: str
    body: str
    where_to_send: str
    review_note: str


# YouTube monitoring (D-126)
class MonitorHitOut(BaseModel):
    id: str
    title_id: str
    title: str
    video_id: str
    url: str
    video_title: str
    channel_title: str
    published_at: datetime | None
    duration_sec: int | None
    reason: str
    status: Literal["new", "dismissed", "case_opened"]
    case_id: str | None
    found_at: datetime


class MonitorPage(BaseModel):
    items: list[MonitorHitOut]
    next_cursor: str | None


class MonitorStatusOut(BaseModel):
    enabled: bool
    searches_per_day: int
    searched_today: int
    last_run_at: datetime | None
    titles_never_searched: int


# Appeals against a leak-trace restriction (D-128)
AppealStatus = Literal["invited", "open", "upheld", "overturned", "expired"]


class AppealView(BaseModel):
    """What the holder sees behind the email's link: no one else's details."""

    status: AppealStatus
    reason: str
    suspended: bool
    premieres: bool
    restricted_at: datetime
    expires_at: datetime
    submitted_at: datetime | None
    decided_at: datetime | None


class AppealIn(BaseModel):
    message: str = Field(min_length=20, max_length=2000)


class AppealOut(BaseModel):
    id: str
    user_id: str
    email: str
    display_name: str
    status: AppealStatus
    reason: str
    suspended: bool
    premieres: bool
    code: str | None
    message: str | None
    restricted_at: datetime
    submitted_at: datetime | None
    decided_at: datetime | None
    decision_note: str | None
    # Whether the restriction is still in place now (an admin may have lifted it by hand).
    still_suspended: bool
    still_blocked: bool


class AppealPage(BaseModel):
    items: list[AppealOut]
    next_cursor: str | None = None
    open: int


class AppealDecisionIn(BaseModel):
    outcome: Literal["upheld", "overturned"]
    # Sent to the holder in the outcome email, so write it for them.
    note: str = Field(min_length=3, max_length=1000)

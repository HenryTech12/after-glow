"""Studio subtitle contract (D-073)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

TrackStatus = Literal["queued", "running", "draft", "ready", "failed", "skipped"]
LANGUAGE_PATTERN = r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$"


class CueOut(BaseModel):
    start: float
    end: float
    text: str


class SubtitleTrackOut(BaseModel):
    id: str
    origin: Literal["auto", "upload"]
    # The audio track an auto track was transcribed from.
    audio_order: int | None
    language: str
    label: str
    status: TrackStatus
    progress: float
    cue_count: int
    version: int
    engine: str | None
    language_probability: float | None
    error: str | None
    reviewed_by: str | None
    reviewed_at: datetime | None
    updated_at: datetime


class SubtitleTrackDetail(SubtitleTrackOut):
    cues: list[CueOut]


class SubtitleTracks(BaseModel):
    # The cut the tracks belong to: the one the title plays, else the newest one encoded.
    asset_id: str | None
    duration_sec: float | None
    items: list[SubtitleTrackOut]


class CueIn(BaseModel):
    start: float
    end: float
    text: str = Field(max_length=400)


class SaveCuesIn(BaseModel):
    cues: list[CueIn] = Field(max_length=20_000)
    # The version these edits were made on: a save over someone else's newer one is refused.
    version: int = Field(ge=1)


class ApproveIn(BaseModel):
    version: int = Field(ge=1)


class UploadSubtitlesIn(BaseModel):
    language: str = Field(pattern=LANGUAGE_PATTERN)
    label: str | None = Field(default=None, min_length=1, max_length=64)
    format: Literal["srt", "vtt"]
    # The file as sent, base64: its encoding is worked out on the server.
    data: str = Field(min_length=1, max_length=2_800_000)

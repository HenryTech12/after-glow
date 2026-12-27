from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

VideoType = Literal["video/mp4", "video/quicktime", "video/x-matroska", "video/webm"]
Hex64 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class UploadCreate(BaseModel):
    title_id: str = Field(min_length=1, max_length=120)
    # Required for a series: the episode this video is the cut of (D-079).
    episode_id: str | None = Field(default=None, min_length=1, max_length=96)
    filename: str = Field(min_length=1, max_length=400)
    size: int
    # Checked by hand (UPLOAD_TYPE), so a wrong type gets the upload's own error code.
    type: str = Field(max_length=100)
    duration_sec: float
    width: int
    height: int
    # The rights declaration (a required checkbox): the uploader owns the work, or holds a
    # licence for it that the title's licence record describes.
    rights_basis: str = Field(max_length=20)
    rights_confirmed: bool


class UploadPartState(BaseModel):
    number: int
    done: bool
    # For a part storage holds: its ETag and SHA-256 (hex), so an upload resumes after a
    # reload, or on another device, without anything kept in the browser.
    etag: str | None = None
    sha256: str | None = None


class UploadSessionOut(BaseModel):
    id: str
    title_id: str
    episode_id: str | None = None
    part_size: int
    parts: list[UploadPartState]
    completed: bool
    job_id: str | None
    expires_at: datetime


class PartRequest(BaseModel):
    number: int = Field(ge=1, le=10_000)
    sha256: Hex64


class PartsIn(BaseModel):
    parts: list[PartRequest] = Field(min_length=1, max_length=16)


class PartUrl(BaseModel):
    number: int
    url: str


class PartUrls(BaseModel):
    parts: list[PartUrl]
    expires_at: datetime


class CompletedPartIn(BaseModel):
    number: int = Field(ge=1, le=10_000)
    etag: str = Field(max_length=100)


class CompleteIn(BaseModel):
    sha256: Hex64
    parts: list[CompletedPartIn] = Field(max_length=10_000)


class JobFile(BaseModel):
    name: str
    size: int
    type: str
    duration_sec: float
    width: int
    height: int
    sha256: str


class LadderRung(BaseModel):
    codec: Literal["h264", "av1"]
    height: int
    width: int | None = None
    crf: int
    maxrate_kbps: int


class RenditionOut(BaseModel):
    """One thing the encoder makes (D-071), with its own progress. Sizes and bitrates are set
    once it is done."""

    name: str
    stage: Literal["h264", "av1"]
    kind: Literal["posters", "audio", "video"]
    codec: str
    status: Literal["pending", "running", "done", "failed"]
    progress: float
    width: int | None
    height: int | None
    language: str | None
    label: str | None
    bytes: int | None
    avg_kbps: int | None
    peak_kbps: int | None
    encode_seconds: float | None
    error: str | None


class JobSubtitles(BaseModel):
    id: str
    language: str
    label: str
    status: Literal["queued", "running", "draft", "ready", "failed", "skipped"]
    progress: float
    error: str | None


class JobEpisode(BaseModel):
    id: str
    season: int
    number: int
    title: str


class ProcessingJobOut(BaseModel):
    id: str
    title_id: str
    # The episode this cut belongs to, for a series (D-079).
    episode: JobEpisode | None = None
    file: JobFile
    stage: Literal["uploading", "probe", "waiting", "h264", "av1", "ready", "failed"]
    progress: float
    ladder: list[LadderRung]
    renditions: list[RenditionOut] = []
    # The H.264 ladder up to 720p and the audio are live: the title can be published (D-072).
    published: bool = False
    # Auto subtitles of this cut, made beside the job (D-073).
    subtitles: list["JobSubtitles"] = []
    error: str | None
    created_at: datetime


class ProcessingJobs(BaseModel):
    items: list[ProcessingJobOut]

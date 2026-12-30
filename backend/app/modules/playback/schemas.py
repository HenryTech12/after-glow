"""The playback contract (spec 8.7, D-075), the same one the web app's mock implements."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.modules.ads.schemas import AdOut
from app.modules.library.schemas import EpisodeRef


class SourceOut(BaseModel):
    codec: Literal["h264", "av1"]
    url: str
    codecs: str


class PlaybackRendition(BaseModel):
    codec: Literal["h264", "av1"]
    height: int
    # Measured average of the video and its audio, bits per second: what an hour costs.
    average_bps: int
    peak_bps: int


class MarkersOut(BaseModel):
    intro: tuple[int, int] | None
    recap: tuple[int, int] | None
    credits_start: int | None


class SpriteOut(BaseModel):
    url: str
    sheets: list[str]
    interval_sec: int
    columns: int
    rows: int
    count: int
    width: int
    height: int


class SubtitleOut(BaseModel):
    id: str
    language: str
    label: str
    source: Literal["official", "reviewed", "auto"]
    url: str


class LanguageOption(BaseModel):
    language: str
    label: str


class PreferencesOut(BaseModel):
    # A language tag, "off", or None when the viewer never chose.
    subtitle_language: str | None


class PlaybackSessionOut(BaseModel):
    session_id: str
    # Presented with every heartbeat; only this player holds it.
    session_key: str
    heartbeat_sec: int
    # The path token every media URL carries; heartbeats hand out the next one (D-075).
    token: str
    title_id: str
    slug: str
    title: str
    kind: str
    episode: EpisodeRef | None
    next_episode: EpisodeRef | None
    duration_sec: float
    expires_at: str
    sources: list[SourceOut]
    renditions: list[PlaybackRendition]
    markers: MarkersOut
    thumbnails: SpriteOut | None
    poster_url: str | None
    subtitles: list[SubtitleOut]
    translatable_languages: list[LanguageOption]
    audio_tracks: list[LanguageOption]
    resume_position_sec: float | None
    preferences: PreferencesOut
    # The highest rung this viewer may play (D-110), and whether that is Premium's.
    max_height: int
    premium: bool
    # A house pre-roll to show first (D-111), or null.
    ad: AdOut | None = None
    # A code to draw faintly over the picture, as XXXX-XXXX (D-122): random, no personal data.
    watermark: str | None = None


class StartIn(BaseModel):
    episode_id: Annotated[str | None, Field(max_length=64)] = None
    # "native": the browser plays HLS itself (old iOS) and cannot swap tokens mid-film, so the
    # token lasts the whole film (D-075). Heartbeats still re-check the rights and the limit.
    engine: Literal["mse", "native"] = "mse"
    # Started in a watch party: a premiere seat the host bought for it may let this member in.
    party_id: Annotated[str | None, Field(min_length=1, max_length=24)] = None


class QoeError(BaseModel):
    at: Annotated[float, Field(ge=0, le=86_400)]
    code: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.:-]+$")]
    fatal: bool = False


class QoeBatch(BaseModel):
    """What happened since the last batch (deltas), numbered so a repeat counts once."""

    seq: Annotated[int, Field(ge=1, le=100_000)]
    codec: Literal["h264", "av1"] | None = None
    startup_ms: Annotated[int | None, Field(ge=0, le=600_000)] = None
    start_height: Annotated[int | None, Field(ge=1, le=4320)] = None
    max_height: Annotated[int | None, Field(ge=1, le=4320)] = None
    played_sec: Annotated[float, Field(ge=0, le=3600)] = 0
    rebuffer_sec: Annotated[float, Field(ge=0, le=3600)] = 0
    rebuffer_count: Annotated[int, Field(ge=0, le=1000)] = 0
    # Sum of bitrate x seconds played at it, in bits, over played_sec.
    bits: Annotated[float, Field(ge=0, le=3600 * 100_000_000)] = 0
    errors: Annotated[list[QoeError], Field(max_length=20)] = Field(default_factory=list)


class HeartbeatIn(BaseModel):
    key: Annotated[str, Field(min_length=20, max_length=100)]
    # The playhead; without it the beat marks no stretch of the cut as watched (D-091).
    position_sec: Annotated[float | None, Field(ge=0, le=86_400)] = None
    playing: bool = True
    qoe: QoeBatch | None = None


class HeartbeatOut(BaseModel):
    token: str
    expires_at: str
    heartbeat_sec: int
    # False once a long pause gave the screen back (D-076): the player claims one with a
    # heartbeat saying it is playing before it plays again.
    holds_screen: bool = True


class EndIn(BaseModel):
    key: Annotated[str, Field(min_length=20, max_length=100)]
    # The playhead when the page went (D-091), for the last stretch's retention.
    position_sec: Annotated[float | None, Field(ge=0, le=86_400)] = None
    qoe: QoeBatch | None = None


class PreferencesIn(BaseModel):
    subtitle_language: Annotated[
        str | None, Field(max_length=35, pattern=r"^(off|[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3})$")
    ] = None

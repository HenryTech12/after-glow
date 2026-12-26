"""The per-title encoding plan (spec 7, D-071), from the sandbox's reading of the source.

Pure functions, no I/O: what to make (renditions), at which sizes, frame rates, keyframe
intervals and bitrate caps. The pipeline (service.py) runs the plan; ffmpeg.py turns each
rendition into an FFmpeg command.
"""

import math
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Any

# Segments of 4 s with a keyframe at every boundary, identical across every rendition and both
# codecs, so players switch quality on any segment (spec 7: 4 to 6 s aligned segments).
SEGMENT_SECONDS = 4
# The first segment of every H.264 rung is this long (D-076): on a slow network the first
# frame needs only half a segment's bytes. The keyframe at this time is forced, by time, so it
# falls on the same frame in every rung; the rest of the film keeps SEGMENT_SECONDS.
FIRST_SEGMENT_SECONDS = 2

# Ladder rungs by height, each fitted into a 16:9 box (a 4:3 or vertical film keeps its shape
# inside it). The bitrate caps bound data per hour; CRF sets the quality under the cap.
RUNG_HEIGHTS = (240, 360, 480, 720, 1080)
H264_MAXRATE_KBPS = {240: 400, 360: 700, 480: 1200, 720: 2500, 1080: 4500}
H264_CRF = {240: 24, 360: 24, 480: 24, 720: 23, 1080: 23}
# AV1 reaches the same picture with about 40 % fewer bits, so its caps are 60 % of H.264's.
AV1_MAXRATE_KBPS = {h: round(k * 0.6) for h, k in H264_MAXRATE_KBPS.items()}
# H.264 rungs from this height get their own queue and more CPUs (D-072).
HD_MIN_RUNG = 1080
# The title is published once posters, audio and the H.264 rungs up to here are done; higher
# rungs are added to the master playlist as they finish (D-072).
PUBLISH_MAX_RUNG = 720
AV1_CRF = {240: 36, 360: 36, 480: 36, 720: 34, 1080: 34}
# How far SVT-AV1 may go over its cap (percent). Its default, 50, measured 19 % over the 1080p
# cap on a hard source; 10 measured 13 % under it (D-071).
AV1_MBR_OVERSHOOT_PCT = 10
# A top rung at the source's own size (smaller than the next box) is made only when it has
# clearly more pixels than the rung below; otherwise it would cost encode time for nothing.
TOP_RUNG_MIN_GAIN = 1.4
# Rungs at or below this height run at half the frame rate when the source is above 31 fps.
HALF_RATE_MAX_HEIGHT = 480

# Audio: AAC-LC stereo, loudness-normalised (EBU R128). Two bitrates of every track: the low
# one goes with 240p and 360p, the high one with 480p and above.
AUDIO_LOW_KBPS = 64
AUDIO_HIGH_KBPS = 128
AUDIO_LOW_MAX_HEIGHT = 360
LOUDNESS_TARGET_LUFS = -16.0
LOUDNESS_TRUE_PEAK = -1.5
LOUDNESS_RANGE = 11.0
MAX_AUDIO_TRACKS = 8

# Scrub previews: one 160 px wide frame every few seconds, 10 by 10 per sprite sheet.
SPRITE_WIDTH = 160
SPRITE_COLUMNS = 10
SPRITE_ROWS = 10
# Poster frames: the most typical frame of a short window at these points of the film.
POSTER_AT = (0.1, 0.5, 0.8)
POSTER_WINDOW_SECONDS = 6
POSTER_MAX_WIDTH = 1280

# ISO 639-2 (as in containers) to BCP 47 (as in HLS), with display names.
LANGUAGES: dict[str, tuple[str, str]] = {
    "eng": ("en", "English"),
    "fra": ("fr", "French"),
    "fre": ("fr", "French"),
    "yor": ("yo", "Yorùbá"),
    "hau": ("ha", "Hausa"),
    "ibo": ("ig", "Igbo"),
    "pcm": ("pcm", "Nigerian Pidgin"),
    "swa": ("sw", "Swahili"),
    "zul": ("zu", "Zulu"),
    "amh": ("am", "Amharic"),
    "ara": ("ar", "Arabic"),
    "por": ("pt", "Portuguese"),
    "spa": ("es", "Spanish"),
    "deu": ("de", "German"),
    "ger": ("de", "German"),
    "ita": ("it", "Italian"),
    "hin": ("hi", "Hindi"),
    "tam": ("ta", "Tamil"),
    "tel": ("te", "Telugu"),
    "kor": ("ko", "Korean"),
    "jpn": ("ja", "Japanese"),
    "zho": ("zh", "Chinese"),
    "chi": ("zh", "Chinese"),
    "rus": ("ru", "Russian"),
    "tur": ("tr", "Turkish"),
}


@dataclass(frozen=True)
class AudioTrack:
    order: int  # 0, 1, … in the source's audio order (names the rendition)
    map: str  # FFmpeg's stream specifier: 0:{absolute index}, or 0:a:{order} if unknown
    language: str  # BCP 47, "und" when unknown
    name: str  # unique among the tracks
    default: bool
    channels: int


@dataclass(frozen=True)
class Source:
    width: int  # display size: rotation and pixel aspect applied
    height: int
    duration_sec: float
    fps: Fraction
    video_map: str  # 0:{absolute index}: never a cover-art picture stream
    audio: tuple[AudioTrack, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class Rendition:
    stage: str  # "h264" or "av1"
    kind: str  # "posters", "audio" or "video"
    name: str
    codec: str
    height: int = 0
    width: int = 0
    rung: int = 0  # the ladder rung it stands for (240 … 1080)
    fps: str = ""  # a rational, e.g. "24000/1001"
    gop: int = 0  # frames between keyframes
    crf: int = 0
    maxrate_kbps: int = 0
    audio_map: str | None = None
    language: str | None = None
    label: str | None = None
    default: bool = False
    sprite: bool = False  # the lowest H.264 rung also makes the scrub-preview sprite

    def details(self) -> dict[str, Any]:
        return {
            "rung": self.rung,
            "fps": self.fps,
            "gop": self.gop,
            "crf": self.crf,
            "maxrate_kbps": self.maxrate_kbps,
            "sprite": self.sprite,
            "default": self.default,
        }


def _fraction(value: object) -> Fraction | None:
    try:
        f = Fraction(str(value))
    except (ValueError, ZeroDivisionError):
        return None
    return f if 0 < f <= 240 else None


def _even(x: float | Fraction) -> int:
    return max(2, round(x / 2) * 2)


def source_from(summary: dict[str, Any], duration_sec: float) -> Source:
    """The source as the encoder sees it, from the upload check's probe summary."""
    videos = summary.get("video") or []
    if not videos:
        raise ValueError("the source has no video stream")
    v = videos[0]
    width, height = int(v.get("width") or 0), int(v.get("height") or 0)
    sar = _fraction(str(v.get("sample_aspect_ratio") or "1:1").replace(":", "/")) or Fraction(1)
    if sar != 1:
        width = _even(width * sar)
    if int(v.get("rotation") or 0) in (90, 270):
        width, height = height, width
    fps = _fraction(v.get("frame_rate")) or _fraction(v.get("r_frame_rate")) or Fraction(30)
    if fps > 120:
        fps = Fraction(30)
    fps = fps.limit_denominator(1001)
    return Source(
        width=width,
        height=height,
        duration_sec=duration_sec,
        fps=fps,
        video_map=f"0:{int(v['index'])}" if v.get("index") is not None else "0:v:0",
        audio=_audio_tracks(summary.get("audio") or []),
    )


def _audio_tracks(streams: list[dict[str, Any]]) -> tuple[AudioTrack, ...]:
    tracks: list[AudioTrack] = []
    used: dict[str, int] = {}
    has_default = any(s.get("default") for s in streams[:MAX_AUDIO_TRACKS])
    for order, s in enumerate(streams[:MAX_AUDIO_TRACKS]):
        raw = str(s.get("language") or "und").strip().lower()
        code, name = LANGUAGES.get(
            raw, (raw if raw.isalpha() and len(raw) in (2, 3) else "und", "")
        )
        title = str(s.get("title") or "").strip()[:40]
        label = title or name or (f"Audio {order + 1}" if code == "und" else code)
        used[label] = used.get(label, 0) + 1
        if used[label] > 1:
            label = f"{label} {used[label]}"
        tracks.append(
            AudioTrack(
                order=order,
                map=f"0:{int(s['index'])}" if s.get("index") is not None else f"0:a:{order}",
                language=code,
                name=label,
                default=bool(s.get("default")) if has_default else order == 0,
                channels=int(s.get("channels") or 2),
            )
        )
    # Exactly one default track.
    first = next((t for t in tracks if t.default), None)
    return tuple(AudioTrack(**{**t.__dict__, "default": t is first}) for t in tracks)


def ladder_sizes(width: int, height: int) -> list[tuple[int, int, int]]:
    """(rung, width, height) for each rung, never above the source's own size."""
    sizes: list[tuple[int, int, int]] = []
    for rung in RUNG_HEIGHTS:
        box_w, box_h = rung * 16 / 9, rung
        scale = min(box_w / width, box_h / height)
        if scale < 1:
            sizes.append((rung, _even(width * scale), _even(height * scale)))
            continue
        # The source fits inside this box: its own size is the top rung, if worth making.
        own = (rung, _even(width), _even(height))
        if not sizes or own[1] * own[2] >= TOP_RUNG_MIN_GAIN * sizes[-1][1] * sizes[-1][2]:
            sizes.append(own)
        break
    return sizes


def keyframe_interval(fps: Fraction) -> int:
    """Frames per segment at the full frame rate: even, so half-rate rungs align too."""
    return max(2, 2 * round(float(fps) * SEGMENT_SECONDS / 2))


def ladder(width: int, height: int) -> list[dict[str, Any]]:
    """The planned ladder as stored on the job: H.264 then AV1, rung by rung."""
    out: list[dict[str, Any]] = []
    for codec, crf, caps in (
        ("h264", H264_CRF, H264_MAXRATE_KBPS),
        ("av1", AV1_CRF, AV1_MAXRATE_KBPS),
    ):
        for rung, w, h in ladder_sizes(width, height):
            out.append(
                {
                    "codec": codec,
                    "height": h,
                    "width": w,
                    "crf": crf[rung],
                    "maxrate_kbps": caps[rung],
                }
            )
    return out


def renditions(source: Source) -> list[Rendition]:
    """Everything to make, in order: posters, audio and the H.264 ladder (published first),
    then the AV1 ladder on the low-priority queue."""
    gop_full = keyframe_interval(source.fps)
    plan: list[Rendition] = [Rendition(stage="h264", kind="posters", name="posters", codec="jpeg")]
    for t in source.audio:
        plan.append(
            Rendition(
                stage="h264",
                kind="audio",
                name=f"audio_{t.order}",
                codec="aac",
                audio_map=t.map,
                language=t.language,
                label=t.name,
                default=t.default,
            )
        )
    sizes = ladder_sizes(source.width, source.height)
    for stage, crf, caps in (
        ("h264", H264_CRF, H264_MAXRATE_KBPS),
        ("av1", AV1_CRF, AV1_MAXRATE_KBPS),
    ):
        for i, (rung, w, h) in enumerate(sizes):
            half = rung <= HALF_RATE_MAX_HEIGHT and source.fps > 31
            fps = source.fps / 2 if half else source.fps
            plan.append(
                Rendition(
                    stage=stage,
                    kind="video",
                    name=f"{stage}_{rung}p",
                    codec=stage,
                    height=h,
                    width=w,
                    rung=rung,
                    fps=f"{fps.numerator}/{fps.denominator}",
                    gop=gop_full // 2 if half else gop_full,
                    crf=crf[rung],
                    maxrate_kbps=caps[rung],
                    sprite=stage == "h264" and i == 0,
                )
            )
    return plan


def segment_seconds(source: Source) -> float:
    return keyframe_interval(source.fps) / float(source.fps)


def sprite_interval(duration_sec: float) -> int:
    """Seconds between scrub-preview frames: finer for short videos."""
    if duration_sec <= 600:
        return 2
    if duration_sec <= 3600:
        return 5
    return 10


def sprite_size(source: Source) -> tuple[int, int]:
    return SPRITE_WIDTH, _even(SPRITE_WIDTH * source.height / source.width)


def poster_size(source: Source) -> tuple[int, int]:
    w = min(POSTER_MAX_WIDTH, _even(source.width))
    return w, _even(w * source.height / source.width)


def poster_times(duration_sec: float) -> list[tuple[float, float]]:
    """(start, length) of each poster window."""
    out = []
    for at in POSTER_AT:
        start = round(duration_sec * at, 3)
        out.append((start, round(max(0.5, min(POSTER_WINDOW_SECONDS, duration_sec - start)), 3)))
    return out


def audio_kbps_for(rung: int) -> int:
    return AUDIO_LOW_KBPS if rung <= AUDIO_LOW_MAX_HEIGHT else AUDIO_HIGH_KBPS


def expected_bytes(r: Rendition, duration_sec: float) -> int:
    """An upper bound on a rendition's output, for the scratch-space watchdog."""
    if r.kind == "video":
        kbps = r.maxrate_kbps * 1.5 + 64
    elif r.kind == "audio":
        kbps = (AUDIO_LOW_KBPS + AUDIO_HIGH_KBPS) * 1.5
    else:
        kbps = 16
    extra = 64 * 1024 * 1024 if r.sprite or r.kind == "posters" else 8 * 1024 * 1024
    return int(kbps * 1000 / 8 * math.ceil(duration_sec)) + extra

"""What an uploaded video must be (D-070), judged from the sandbox's ffprobe output. The ladder
planned from it is app.modules.video_processing.plan (D-071)."""

from dataclasses import dataclass
from typing import Any

VIDEO_TYPES = {
    "video/mp4": "MP4",
    "video/quicktime": "MOV",
    "video/x-matroska": "MKV",
    "video/webm": "WebM",
}
# A clip shorter than this cannot make the ladder (segments are 4 to 6 s; spec 7).
MIN_DURATION_SEC = 2.0
WEBM_VIDEO = {"vp8", "vp9", "av1"}
WEBM_AUDIO = {"opus", "vorbis"}


class Rejected(Exception):
    """The file is not what it was declared to be, or not a usable video: upload another."""


@dataclass(frozen=True)
class Checked:
    duration_sec: float
    width: int
    height: int
    summary: dict[str, Any]


def _container(fmt: dict[str, Any]) -> str:
    """The real container: MP4, MOV, MKV, WebM, or what ffprobe calls it."""
    names = set(str(fmt.get("format_name", "")).split(","))
    if "mov" in names or "mp4" in names:
        brand = str((fmt.get("tags") or {}).get("major_brand", "")).strip().lower()
        return "MOV" if brand == "qt" else "MP4"
    if "matroska" in names or "webm" in names:
        return "Matroska"
    return str(fmt.get("format_long_name") or fmt.get("format_name") or "unknown")


def check(declared_type: str, probe: dict[str, Any]) -> Checked:
    fmt = probe.get("format") or {}
    streams = [s for s in probe.get("streams") or [] if isinstance(s, dict)]
    video = [
        s
        for s in streams
        if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")
    ]
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    declared = VIDEO_TYPES.get(declared_type)
    if declared is None:
        raise Rejected("Upload an MP4, MOV, MKV or WebM video.")
    container = _container(fmt)
    if declared in ("MKV", "WebM"):
        matches = container == "Matroska"
    elif declared == "MOV":
        # QuickTime and MP4 share one format; files saved as .mov from many tools carry an MP4
        # brand, so MOV accepts both. An MP4 must not be QuickTime.
        matches = container in ("MOV", "MP4")
    else:
        matches = container == "MP4"
    if not matches:
        raise Rejected(f"This file is {_article(container)} {container} file, not {declared}.")
    if not video:
        raise Rejected("This file has no video track.")
    first = video[0]
    if declared == "WebM":
        codecs = {str(s.get("codec_name")) for s in video} | {
            str(s.get("codec_name")) for s in audio
        }
        allowed = WEBM_VIDEO | WEBM_AUDIO
        if not codecs <= allowed:
            raise Rejected("This file is a Matroska (MKV) video, not WebM.")
    width = int(first.get("width") or 0)
    height = int(first.get("height") or 0)
    if width <= 0 or height <= 0:
        raise Rejected("The video track has no picture size.")
    try:
        duration = float(fmt.get("duration") or first.get("duration") or 0)
    except (TypeError, ValueError):
        duration = 0.0
    if duration < MIN_DURATION_SEC:
        raise Rejected("The video is too short to process (under 2 seconds).")
    summary = {
        "container": container,
        "duration_sec": round(duration, 3),
        "bit_rate": _int(fmt.get("bit_rate")),
        "video": [
            {
                # The absolute stream index, so the encoder maps this stream (not cover art).
                "index": s.get("index"),
                "codec": s.get("codec_name"),
                "width": s.get("width"),
                "height": s.get("height"),
                "frame_rate": s.get("avg_frame_rate"),
                "r_frame_rate": s.get("r_frame_rate"),
                "sample_aspect_ratio": s.get("sample_aspect_ratio"),
                "rotation": _rotation(s),
                "pix_fmt": s.get("pix_fmt"),
            }
            for s in video
        ],
        "audio": [
            {
                "index": s.get("index"),
                "codec": s.get("codec_name"),
                "channels": s.get("channels"),
                "language": (s.get("tags") or {}).get("language"),
                "title": (s.get("tags") or {}).get("title"),
                "default": bool((s.get("disposition") or {}).get("default")),
            }
            for s in audio
        ],
        "subtitles": sum(1 for s in streams if s.get("codec_type") == "subtitle"),
    }
    return Checked(duration_sec=duration, width=width, height=height, summary=summary)


def _rotation(stream: dict[str, Any]) -> int:
    """The display rotation in degrees (0, 90, 180 or 270), from side data or the old tag."""
    value: object = None
    for side in stream.get("side_data_list") or []:
        if isinstance(side, dict) and "rotation" in side:
            value = side["rotation"]
    if value is None:
        value = (stream.get("tags") or {}).get("rotate")
    try:
        degrees = round(float(str(value))) if value is not None else 0
    except ValueError:
        degrees = 0
    return degrees % 360 if degrees % 90 == 0 else 0


def _article(word: str) -> str:
    return "an" if word[:1].upper() in "AEIOU" or word in ("MKV", "MOV", "MP4") else "a"


def _int(value: object) -> int | None:
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return None

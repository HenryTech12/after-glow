"""HLS bookkeeping (D-071): reading the media playlists FFmpeg wrote, measuring what each
rendition costs per segment, the codec strings players need, the master playlist, and the
WebVTT that maps scrub times to sprite tiles."""

import math
import re
import struct
from dataclasses import dataclass
from pathlib import Path

SEGMENT_NAME = re.compile(r"^(seg|lo|hi)_\d{5}\.m4s$")
INIT_NAME = re.compile(r"^((lo|hi)_)?init\.mp4$")
AAC_LC = "mp4a.40.2"


class PlaylistError(Exception):
    """A playlist FFmpeg wrote is not what the pipeline expects."""


@dataclass(frozen=True)
class MediaStats:
    playlist: str
    init: str
    segments: int
    duration_sec: float
    bytes: int  # init and every segment
    avg_kbps: int
    peak_kbps: int  # the costliest segment, as HLS BANDWIDTH wants


def read_media_playlist(directory: Path, name: str) -> MediaStats:
    """Parses a VOD fMP4 playlist and measures its files. Only the names FFmpeg is told to write
    are accepted, so a playlist can never point outside its rendition."""
    text = (directory / name).read_text(encoding="utf-8")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines or lines[0] != "#EXTM3U" or "#EXT-X-ENDLIST" not in lines:
        raise PlaylistError(f"{name} is not a finished VOD playlist")
    init = ""
    durations: list[tuple[float, str]] = []
    pending: float | None = None
    for line in lines[1:]:
        if line.startswith("#EXT-X-MAP:"):
            match = re.search(r'URI="([^"]+)"', line)
            if not match or not INIT_NAME.match(match.group(1)):
                raise PlaylistError(f"{name} has an unexpected init segment")
            init = match.group(1)
        elif line.startswith("#EXTINF:"):
            try:
                pending = float(line[8:].split(",", 1)[0])
            except ValueError as err:
                raise PlaylistError(f"{name} has a bad segment duration") from err
        elif not line.startswith("#"):
            if pending is None or not SEGMENT_NAME.match(line):
                raise PlaylistError(f"{name} lists an unexpected file")
            durations.append((pending, line))
            pending = None
    if not init or not durations:
        raise PlaylistError(f"{name} has no segments")
    total = (directory / init).stat().st_size
    peak = 0.0
    seconds = 0.0
    # The short first segment (2 s, D-076) opens on a keyframe, and a very short last one is a
    # tail: either would overstate the rate the player sustains (both stay under the VBV cap).
    full = max(d for d, _ in durations)
    for i, (duration, segment) in enumerate(durations):
        size = (directory / segment).stat().st_size
        total += size
        seconds += duration
        short_first = i == 0 and len(durations) > 1 and duration < 0.75 * full
        if duration >= 0.5 and not short_first:
            peak = max(peak, size * 8 / duration / 1000)
    avg = total * 8 / seconds / 1000 if seconds else 0
    return MediaStats(
        playlist=name,
        init=init,
        segments=len(durations),
        duration_sec=round(seconds, 3),
        bytes=total,
        avg_kbps=math.ceil(avg),
        peak_kbps=math.ceil(max(peak, avg)),
    )


def _box(data: bytes, kind: bytes) -> bytes | None:
    """The payload after the first box of this type (enough for avcC and av1C)."""
    at = data.find(kind)
    if at < 4:
        return None
    (size,) = struct.unpack(">I", data[at - 4 : at])
    return data[at + 4 : at - 4 + size] if size >= 12 else None


def video_codec(init: Path) -> str:
    """The RFC 6381 codec string of an fMP4 init segment: avc1.PPCCLL or av01.P.LLT.DD."""
    data = init.read_bytes()[:65536]
    avcc = _box(data, b"avcC")
    if avcc and len(avcc) >= 4:
        return f"avc1.{avcc[1]:02x}{avcc[2]:02x}{avcc[3]:02x}"
    av1c = _box(data, b"av1C")
    if av1c and len(av1c) >= 3:
        profile, level = av1c[1] >> 5, av1c[1] & 0x1F
        tier = "H" if av1c[2] & 0x80 else "M"
        depth = 12 if av1c[2] & 0x20 else 10 if av1c[2] & 0x40 else 8
        return f"av01.{profile}.{level:02d}{tier}.{depth:02d}"
    raise PlaylistError(f"{init.name} carries no H.264 or AV1 configuration")


@dataclass(frozen=True)
class AudioEntry:
    name: str  # the rendition's name: audio_0, …
    language: str
    label: str
    default: bool
    low: MediaStats
    high: MediaStats


@dataclass(frozen=True)
class VideoEntry:
    name: str  # h264_720p, …
    codec: str  # the codec string
    width: int
    height: int
    fps: float
    rung: int
    stats: MediaStats


def _quote(value: str) -> str:
    return value.replace('"', "'").replace("\n", " ")


def master_playlist(
    videos: list[VideoEntry], audio: list[AudioEntry], low_audio_max_rung: int
) -> str:
    """The master playlist: every video rendition (H.264 first, then AV1 when ready), each with
    its audio group: the low-bitrate tracks with the small rungs, the high with the rest."""
    lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"]
    for group, pick in (("aud-lo", "low"), ("aud-hi", "high")):
        for a in audio:
            stats: MediaStats = getattr(a, pick)
            lines.append(
                f'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="{group}",LANGUAGE="{a.language}",'
                f'NAME="{_quote(a.label)}",DEFAULT={"YES" if a.default else "NO"},'
                f'AUTOSELECT=YES,CHANNELS="2",URI="{a.name}/{stats.playlist}"'
            )
    for v in videos:
        group = "aud-lo" if v.rung <= low_audio_max_rung else "aud-hi"
        pick = "low" if group == "aud-lo" else "high"
        peak_audio = max((getattr(a, pick).peak_kbps for a in audio), default=0)
        avg_audio = max((getattr(a, pick).avg_kbps for a in audio), default=0)
        codecs = f"{v.codec},{AAC_LC}" if audio else v.codec
        attrs = [
            f"BANDWIDTH={(v.stats.peak_kbps + peak_audio) * 1000}",
            f"AVERAGE-BANDWIDTH={(v.stats.avg_kbps + avg_audio) * 1000}",
            f'CODECS="{codecs}"',
            f"RESOLUTION={v.width}x{v.height}",
            f"FRAME-RATE={v.fps:.3f}",
        ]
        if audio:
            attrs.append(f'AUDIO="{group}"')
        lines.append("#EXT-X-STREAM-INF:" + ",".join(attrs))
        lines.append(f"{v.name}/{v.stats.playlist}")
    return "\n".join(lines) + "\n"


def _clock(seconds: float) -> str:
    ms = round(seconds * 1000)
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def sprite_vtt(
    duration_sec: float, interval: int, size: tuple[int, int], columns: int, rows: int, sheets: int
) -> str:
    """WebVTT cues from each interval of the film to its tile: sprite_NNN.jpg#xywh=x,y,w,h."""
    w, h = size
    per_sheet = columns * rows
    lines = ["WEBVTT", ""]
    count = min(math.ceil(duration_sec / interval), sheets * per_sheet)
    for i in range(count):
        sheet, at = divmod(i, per_sheet)
        row, col = divmod(at, columns)
        start, end = i * interval, min(duration_sec, (i + 1) * interval)
        lines += [
            f"{_clock(start)} --> {_clock(end)}",
            f"sprite_{sheet + 1:03d}.jpg#xywh={col * w},{row * h},{w},{h}",
            "",
        ]
    return "\n".join(lines)

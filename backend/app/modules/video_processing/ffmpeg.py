"""FFmpeg arguments for each rendition (D-071). They run inside the sandbox, where the source is
http://127.0.0.1:8080/media (the relay) and /out is the run's scratch directory."""

import json
import re
from typing import Any

from app.core.config import Settings
from app.modules.video_processing.plan import (
    AUDIO_HIGH_KBPS,
    AUDIO_LOW_KBPS,
    AV1_MBR_OVERSHOOT_PCT,
    FIRST_SEGMENT_SECONDS,
    LOUDNESS_RANGE,
    LOUDNESS_TARGET_LUFS,
    LOUDNESS_TRUE_PEAK,
    SPRITE_COLUMNS,
    SPRITE_ROWS,
    Rendition,
    Source,
)

SOURCE_URL = "http://127.0.0.1:8080/media"
# Below this the track is silence (or nearly): it is encoded as it is, not amplified.
SILENT_LUFS = -70.0
# Stereo at 48 kHz before measuring and normalising: what is measured is what is heard.
AUDIO_PREPARE = "aformat=sample_rates=48000:channel_layouts=stereo"

# Names FFmpeg writes in /out; the worker uploads only names matching these.
VIDEO_FILES = re.compile(r"^(index\.m3u8|init\.mp4|seg_\d{5}\.m4s|sprite_\d{3}\.jpg)$")
AUDIO_FILES = re.compile(r"^((lo|hi)\.m3u8|(lo|hi)_init\.mp4|(lo|hi)_\d{5}\.m4s)$")
POSTER_FILES = re.compile(r"^poster_\d\.jpg$")


def _input(start: float | None = None, length: float | None = None) -> list[str]:
    args = [
        "-protocol_whitelist",
        "http,tcp",
        # The relay may drop a long read; FFmpeg picks up where it was with a range request.
        "-reconnect",
        "1",
        "-reconnect_on_network_error",
        "1",
        "-reconnect_delay_max",
        "10",
    ]
    if start is not None:
        args += ["-ss", f"{start:.3f}"]
    if length is not None:
        args += ["-t", f"{length:.3f}"]
    return [*args, "-i", SOURCE_URL]


def _common(log_level: str = "error") -> list[str]:
    return ["-hide_banner", "-nostdin", "-nostats", "-v", log_level]


def _progress() -> list[str]:
    return ["-progress", "pipe:1", "-stats_period", "2"]


def _hls(
    prefix: str, segment_seconds: float, playlist: str, first_seconds: float | None = None
) -> list[str]:
    init = f"{prefix}_init.mp4" if prefix != "seg" else "init.mp4"
    # In a VOD playlist FFmpeg 6.1 cuts every segment at hls_init_time, not only the first, so
    # it is set only where keyframes alone decide the cuts (video with a forced first keyframe).
    first = ["-hls_init_time", f"{first_seconds:.3f}"] if first_seconds else []
    return [
        "-f",
        "hls",
        *first,
        "-hls_time",
        f"{segment_seconds:.3f}",
        "-hls_playlist_type",
        "vod",
        "-hls_segment_type",
        "fmp4",
        "-hls_flags",
        "independent_segments",
        "-hls_fmp4_init_filename",
        init,
        "-hls_segment_filename",
        f"/out/{prefix}_%05d.m4s",
        f"/out/{playlist}",
    ]


def video(
    r: Rendition,
    source: Source,
    segment_seconds: float,
    settings: Settings,
    sprite: tuple[int, int, int] | None = None,
    cpus: int | None = None,
) -> list[str]:
    """One ladder rung as HLS (fMP4); with `sprite` (interval, width, height), the scrub-preview
    sheets from the same decode. `cpus`: the encoder's threads (the container's CPUs)."""
    chain = f"[{source.video_map}]fps={r.fps},scale={r.width}:{r.height},setsar=1,format=yuv420p"
    if sprite:
        interval, sw, sh = sprite
        graph = (
            f"{chain},split=2[v][s];"
            f"[s]fps=1/{interval},scale={sw}:{sh},tile={SPRITE_COLUMNS}x{SPRITE_ROWS}[t]"
        )
    else:
        graph = f"{chain}[v]"
    cpus = cpus or settings.sandbox_encode_cpus
    if r.codec == "h264":
        codec = [
            "-c:v",
            "libx264",
            "-preset",
            settings.video_h264_preset,
            # Main below 720p, High above: every phone of the last decade decodes both, and
            # Baseline would cost 15 to 20 % more data for the same picture (D-071).
            "-profile:v",
            "high" if r.rung >= 720 else "main",
            "-crf",
            str(r.crf),
            "-maxrate",
            f"{r.maxrate_kbps}k",
            "-bufsize",
            f"{r.maxrate_kbps * 2}k",
            "-threads",
            str(cpus),
        ]
    else:
        codec = [
            "-c:v",
            "libsvtav1",
            "-preset",
            str(settings.video_av1_preset),
            "-crf",
            str(r.crf),
            # Capped CRF: CRF sets the quality, mbr the most bits it may spend (kbps).
            "-svtav1-params",
            f"mbr={r.maxrate_kbps}:mbr-overshoot-pct={AV1_MBR_OVERSHOOT_PCT}:scd=0:lp={cpus}",
        ]
    keyframes = ["-g", str(r.gop), "-keyint_min", str(r.gop), "-sc_threshold", "0"]
    first: float | None = None
    if r.codec == "h264":
        # One keyframe forced at FIRST_SEGMENT_SECONDS: x264 counts its GOP again from there,
        # so keyframes fall at 0, 2, 6, 10 s... in every rung, at any frame rate. SVT-AV1 in
        # FFmpeg 6.1 ignores forced keyframes, so the AV1 ladder keeps even segments (D-076).
        first = FIRST_SEGMENT_SECONDS
        keyframes += ["-force_key_frames", f"{FIRST_SEGMENT_SECONDS}"]
    args = [
        *_common(),
        *_input(),
        "-filter_complex",
        graph,
        "-map",
        "[v]",
        "-an",
        "-sn",
        "-dn",
        "-fps_mode",
        "cfr",
        "-r",
        r.fps,
        *codec,
        *keyframes,
        *_progress(),
        # A keyframe ends every segment; cut at each one (a margin under the interval).
        *_hls("seg", segment_seconds * 0.9, "index.m3u8", first and first * 0.9),
    ]
    if sprite:
        args += [
            "-map",
            "[t]",
            "-c:v",
            "mjpeg",
            "-q:v",
            "5",
            "-f",
            "image2",
            "/out/sprite_%03d.jpg",
        ]
    return args


def loudness_measure(audio_map: str) -> list[str]:
    """First pass: measure the track (EBU R128); the JSON is read from the log."""
    return [
        *_common("info"),
        *_input(),
        "-map",
        audio_map,
        "-vn",
        "-sn",
        "-dn",
        "-af",
        f"{AUDIO_PREPARE},loudnorm=I={LOUDNESS_TARGET_LUFS}:TP={LOUDNESS_TRUE_PEAK}"
        f":LRA={LOUDNESS_RANGE}:print_format=json",
        *_progress(),
        "-f",
        "null",
        "-",
    ]


def parse_loudness(log: str) -> dict[str, float] | None:
    """The first pass's measurements, or None when the log holds none."""
    start = log.rfind("{")
    end = log.rfind("}")
    if start < 0 or end < start:
        return None
    try:
        data: Any = json.loads(log[start : end + 1])
    except json.JSONDecodeError:
        return None
    keys = ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")
    try:
        values = {k: float(data[k]) for k in keys}
    except (KeyError, TypeError, ValueError):
        return None
    # "-inf" parses to -inf: silence.
    return values


def audio(audio_map: str, measured: dict[str, float] | None, segment_seconds: float) -> list[str]:
    """Second pass: normalise to about -16 LUFS (linear, with the first pass's figures) and encode
    AAC-LC stereo at the low and high bitrates as two HLS renditions."""
    usable = (
        measured is not None
        and measured["input_i"] > SILENT_LUFS
        and all(abs(v) != float("inf") for v in measured.values())
    )
    if usable and measured is not None:
        norm = (
            f",loudnorm=I={LOUDNESS_TARGET_LUFS}:TP={LOUDNESS_TRUE_PEAK}:LRA={LOUDNESS_RANGE}"
            f":measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
            f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
            f":offset={measured['target_offset']}:linear=true,aresample=48000"
        )
    else:
        norm = ""
    graph = f"[{audio_map}]{AUDIO_PREPARE}{norm},asplit=2[lo][hi]"
    out: list[str] = [*_common(), *_input(), "-filter_complex", graph, *_progress()]
    for name, kbps in (("lo", AUDIO_LOW_KBPS), ("hi", AUDIO_HIGH_KBPS)):
        out += [
            "-map",
            f"[{name}]",
            "-c:a",
            "aac",
            "-b:a",
            f"{kbps}k",
            "-ac",
            "2",
            "-ar",
            "48000",
            *_hls(name, segment_seconds, f"{name}.m3u8"),
        ]
    return out


def posters(source: Source, windows: list[tuple[float, float]], size: tuple[int, int]) -> list[str]:
    """The most typical frame of each window (FFmpeg's thumbnail filter), as JPEG."""
    w, h = size
    args = [*_common()]
    for start, length in windows:
        args += _input(start, length)
    graph = []
    # The thumbnail filter holds every frame it compares: at most 2 s of frames, already
    # scaled down to the poster's size, so three windows of a 4K film stay small.
    frames = max(1, min(48, int(float(source.fps) * min(length for _, length in windows))))
    stream = source.video_map.split(":", 1)[1]  # the same stream in each of the inputs
    for i in range(len(windows)):
        graph.append(f"[{i}:{stream}]scale={w}:{h},setsar=1,thumbnail=n={frames}[p{i}]")
    args += ["-filter_complex", ";".join(graph), *_progress()]
    for i in range(len(windows)):
        args += ["-map", f"[p{i}]", "-frames:v", "1", "-q:v", "3", f"/out/poster_{i + 1}.jpg"]
    return args

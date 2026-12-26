"""The encoding plan (D-071): ladder sizes that never upscale, frame rates and keyframe
intervals that keep every rendition's segments aligned, audio tracks with language tags, and
the FFmpeg arguments and playlists built from them. Pure functions: no sandbox needed."""

import os
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from app.core.config import Settings
from app.modules.video_processing import ffmpeg, hls
from app.modules.video_processing.plan import (
    keyframe_interval,
    ladder,
    ladder_sizes,
    poster_times,
    renditions,
    segment_seconds,
    source_from,
    sprite_interval,
)
from app.modules.video_processing.service import (
    cpus_for,
    encode_seconds_estimate,
    job_progress,
    limits_for,
)
from tests.conftest import make_settings


def summary(
    width: int = 1920,
    height: int = 1080,
    rate: str = "24000/1001",
    audio: list[dict[str, Any]] | None = None,
    **video: Any,
) -> dict[str, Any]:
    return {
        "video": [
            {
                "index": 0,
                "codec": "h264",
                "width": width,
                "height": height,
                "frame_rate": rate,
                "r_frame_rate": rate,
                "sample_aspect_ratio": "1:1",
                "rotation": 0,
                **video,
            }
        ],
        "audio": audio
        if audio is not None
        else [{"index": 1, "codec": "aac", "channels": 2, "language": "eng", "default": True}],
    }


def rungs(width: int, height: int) -> list[tuple[int, int, int]]:
    return ladder_sizes(width, height)


def test_a_1080p_film_gets_the_whole_ladder() -> None:
    assert rungs(1920, 1080) == [
        (240, 426, 240),
        (360, 640, 360),
        (480, 854, 480),
        (720, 1280, 720),
        (1080, 1920, 1080),
    ]


def test_never_upscaled_above_the_source() -> None:
    assert [h for _, _, h in rungs(1280, 720)] == [240, 360, 480, 720]
    # 4K sources stop at 1080p (4K needs a flag; spec 7).
    assert rungs(3840, 2160)[-1] == (1080, 1920, 1080)
    # Between rungs: the source's own size is the top rung, when it is clearly bigger.
    assert rungs(1024, 576)[-1] == (720, 1024, 576)
    # Barely above 480p: not worth another rung.
    assert rungs(864, 486)[-1] == (480, 854, 480)
    # Below 240p: one rung, at the source's own size.
    assert rungs(256, 144) == [(240, 256, 144)]


def test_shapes_fit_inside_each_box() -> None:
    # Scope (2.39:1): width-bound, and every size even.
    scope = rungs(1920, 804)
    assert scope[-1] == (1080, 1920, 804)
    assert scope[0] == (240, 426, 178)
    # 4:3 and vertical video keep their shape.
    assert rungs(1440, 1080)[-1] == (1080, 1440, 1080)
    assert rungs(1080, 1920)[2] == (480, 270, 480)
    assert all(w % 2 == 0 and h % 2 == 0 for _, w, h in rungs(1366, 769))


def test_display_size_applies_rotation_and_pixel_aspect() -> None:
    phone = source_from(summary(1920, 1080, rotation=90), 60)
    assert (phone.width, phone.height) == (1080, 1920)
    anamorphic = source_from(summary(720, 576, sample_aspect_ratio="64:45"), 60)
    assert (anamorphic.width, anamorphic.height) == (1024, 576)


def test_the_stored_ladder_lists_both_codecs() -> None:
    planned = ladder(1280, 720)
    assert [(r["codec"], r["height"]) for r in planned] == [
        ("h264", 240),
        ("h264", 360),
        ("h264", 480),
        ("h264", 720),
        ("av1", 240),
        ("av1", 360),
        ("av1", 480),
        ("av1", 720),
    ]
    h264 = {r["height"]: r["maxrate_kbps"] for r in planned if r["codec"] == "h264"}
    av1 = {r["height"]: r["maxrate_kbps"] for r in planned if r["codec"] == "av1"}
    assert all(av1[h] < h264[h] for h in h264)


@pytest.mark.parametrize(
    ("rate", "gop", "half_gop"),
    [("24000/1001", 96, 48), ("25", 100, 50), ("30000/1001", 120, 60), ("50", 200, 100)],
)
def test_keyframes_line_up_on_every_rung(rate: str, gop: int, half_gop: int) -> None:
    source = source_from(summary(rate=rate), 600)
    assert keyframe_interval(source.fps) == gop
    videos = [r for r in renditions(source) if r.kind == "video"]
    seconds = {round(r.gop / float(Fraction(r.fps)), 6) for r in videos}
    # One segment length for every rendition, H.264 and AV1: players switch on any boundary.
    assert len(seconds) == 1
    assert 3.9 < seconds.pop() < 4.1
    if source.fps > 31:
        small = [r for r in videos if r.rung <= 480]
        assert {r.gop for r in small} == {half_gop}
        assert {Fraction(r.fps) for r in small} == {source.fps / 2}
    assert segment_seconds(source) == pytest.approx(gop / float(source.fps))


def test_odd_frame_rates_fall_back() -> None:
    assert source_from(summary(rate="0/0"), 60).fps == Fraction(30)
    assert source_from(summary(rate="1000"), 60).fps == Fraction(30)
    assert source_from(summary(rate="0/0", r_frame_rate="25/1"), 60).fps == Fraction(25)


def test_audio_tracks_keep_their_languages() -> None:
    source = source_from(
        summary(
            audio=[
                {"index": 1, "channels": 6, "language": "eng", "default": False},
                {"index": 2, "channels": 2, "language": "yor", "default": True},
                {"index": 3, "channels": 2, "language": "eng", "title": "Commentary"},
                {"index": 4, "channels": 2, "language": "eng"},
                {"index": 5, "channels": 2},
            ]
        ),
        60,
    )
    assert [(t.language, t.name, t.default, t.map) for t in source.audio] == [
        ("en", "English", False, "0:1"),
        ("yo", "Yorùbá", True, "0:2"),
        ("en", "Commentary", False, "0:3"),
        ("en", "English 2", False, "0:4"),
        ("und", "Audio 5", False, "0:5"),
    ]
    # Without a default disposition, the first track is the default.
    plain = source_from(summary(audio=[{"index": 1}, {"index": 2, "language": "hau"}]), 60)
    assert [t.default for t in plain.audio] == [True, False]
    assert plain.audio[1].name == "Hausa"
    # A silent film plans video only.
    silent = renditions(source_from(summary(audio=[]), 60))
    assert {r.kind for r in silent} == {"posters", "video"}


def test_the_plan_order_publishes_h264_first() -> None:
    plan = renditions(source_from(summary(1280, 720), 600))
    assert [r.name for r in plan] == [
        "posters",
        "audio_0",
        "h264_240p",
        "h264_360p",
        "h264_480p",
        "h264_720p",
        "av1_240p",
        "av1_360p",
        "av1_480p",
        "av1_720p",
    ]
    assert [r.name for r in plan if r.sprite] == ["h264_240p"]
    assert {r.stage for r in plan[:6]} == {"h264"}


def test_extras_timing() -> None:
    assert sprite_interval(300) == 2
    assert sprite_interval(3000) == 5
    assert sprite_interval(7200) == 10
    assert poster_times(100) == [(10.0, 6.0), (50.0, 6.0), (80.0, 6.0)]
    assert poster_times(3) == [(0.3, 2.7), (1.5, 1.5), (2.4, 0.6)]


# ---- FFmpeg arguments ---------------------------------------------------------------------


def settings() -> Settings:
    return make_settings(video_h264_preset="slow", video_av1_preset=8, sandbox_encode_cpus=2)


def test_h264_arguments() -> None:
    source = source_from(summary(), 600)
    plan = {r.name: r for r in renditions(source)}
    args = ffmpeg.video(plan["h264_1080p"], source, segment_seconds(source), settings())
    line = " ".join(args)
    assert "-i http://127.0.0.1:8080/media" in line
    assert "-protocol_whitelist http,tcp" in line
    assert "[0:0]fps=24000/1001,scale=1920:1080,setsar=1,format=yuv420p[v]" in line
    assert "-c:v libx264 -preset slow -profile:v high -crf 23 -maxrate 4500k -bufsize 9000k" in line
    assert "-g 96 -keyint_min 96 -sc_threshold 0 -force_key_frames 2" in line
    # The first segment is 2 s, the rest 4 s (D-076): cut at each keyframe, a margin under.
    assert "-hls_init_time 1.800 -hls_time 3.604" in line
    assert "-hls_segment_type fmp4" in line and "/out/index.m3u8" in line
    assert all(not a.startswith("/") or a.startswith("/out/") for a in args)
    low = ffmpeg.video(plan["h264_360p"], source, segment_seconds(source), settings())
    assert "-profile:v main" in " ".join(low)


def test_av1_arguments_and_the_sprite() -> None:
    source = source_from(summary(rate="50"), 600)
    plan = {r.name: r for r in renditions(source)}
    av1 = " ".join(ffmpeg.video(plan["av1_720p"], source, 4.0, settings()))
    # SVT-AV1 in FFmpeg 6.1 ignores forced keyframes: the AV1 ladder keeps even segments.
    assert "-force_key_frames" not in av1 and "-hls_init_time" not in av1
    assert (
        "-c:v libsvtav1 -preset 8 -crf 34 -svtav1-params mbr=1500:mbr-overshoot-pct=10:scd=0:lp=2"
        in av1
    )
    sprite = " ".join(ffmpeg.video(plan["h264_240p"], source, 4.0, settings(), (2, 160, 90)))
    assert "fps=25/1" in sprite  # 240p of a 50 fps film runs at 25
    assert "split=2[v][s];[s]fps=1/2,scale=160:90,tile=10x10[t]" in sprite
    assert "/out/sprite_%03d.jpg" in sprite


def test_loudness_is_measured_then_applied() -> None:
    log = "\n".join(
        [
            "noise",
            "[Parsed_loudnorm_1 @ 0x1]",
            "{",
            '\t"input_i" : "-27.65",',
            '\t"input_tp" : "-21.29",',
            '\t"input_lra" : "0.00",',
            '\t"input_thresh" : "-37.65",',
            '\t"output_i" : "-16.0",',
            '\t"target_offset" : "-0.04"',
            "}",
        ]
    )
    measured = ffmpeg.parse_loudness(log)
    assert measured == {
        "input_i": -27.65,
        "input_tp": -21.29,
        "input_lra": 0.0,
        "input_thresh": -37.65,
        "target_offset": -0.04,
    }
    line = " ".join(ffmpeg.audio("0:2", measured, 4.0))
    assert "loudnorm=I=-16.0:TP=-1.5:LRA=11.0:measured_I=-27.65" in line
    assert "linear=true" in line
    assert "-b:a 64k" in line and "-b:a 128k" in line
    assert "/out/lo.m3u8" in line and "/out/hi.m3u8" in line
    # Silence is not amplified; an unreadable measurement is not applied.
    silent = {**measured, "input_i": float("-inf")}
    assert "loudnorm" not in " ".join(ffmpeg.audio("0:2", silent, 4.0))
    assert ffmpeg.parse_loudness("no json here") is None


def test_only_expected_files_are_stored() -> None:
    for name in ("index.m3u8", "init.mp4", "seg_00001.m4s", "sprite_001.jpg"):
        assert ffmpeg.VIDEO_FILES.match(name)
    for name in ("../x", "index.m3u8.bak", "seg_1.m4s", "a.sh", "seg_00001.m4s/x"):
        assert not ffmpeg.VIDEO_FILES.match(name)
    assert ffmpeg.AUDIO_FILES.match("hi_00012.m4s") and not ffmpeg.AUDIO_FILES.match("x.m4s")


# ---- Limits and progress ------------------------------------------------------------------


def test_time_limits_grow_with_the_work() -> None:
    s = settings()
    source = source_from(summary(), 3600)
    plan = {r.name: r for r in renditions(source)}
    small = limits_for(plan["h264_240p"], source, s)
    big = limits_for(plan["h264_1080p"], source, s)
    av1 = limits_for(plan["av1_1080p"], source, s)
    assert s.sandbox_encode_base_seconds < small.seconds < big.seconds < av1.seconds
    short = source_from(summary(), 600)
    assert limits_for(plan["h264_1080p"], short, s).seconds < big.seconds
    # Memory follows the work: a 4K source costs more to decode, even for the smallest rung.
    uhd = source_from(summary(3840, 2160), 3600)
    uhd_small = limits_for({r.name: r for r in renditions(uhd)}["h264_240p"], uhd, s)
    assert int(uhd_small.memory.rstrip("m")) > int(small.memory.rstrip("m"))
    assert int(small.memory.rstrip("m")) < int(big.memory.rstrip("m"))
    assert int(av1.memory.rstrip("m")) <= s.sandbox_encode_memory_max_mb
    # H.264 1080p gets the HD CPUs (capped at the machine's); everything else the same few.
    assert big.cpus == str(min(8, os.cpu_count() or 8)) and big.file_bytes > 0
    assert small.cpus == "2" and av1.cpus == "2"
    # The 720p rung, the last one publishing waits for, gets 4; AV1 720p stays at 2.
    assert limits_for(plan["h264_720p"], source, s).cpus == str(min(4, os.cpu_count() or 4))
    assert limits_for(plan["h264_480p"], source, s).cpus == "2"
    assert limits_for(plan["av1_720p"], source, s).cpus == "2"
    assert cpus_for(plan["h264_1080p"], s.model_copy(update={"sandbox_encode_hd_cpus": 1})) == 1
    assert cpus_for(plan["h264_720p"], s.model_copy(update={"sandbox_encode_720p_cpus": 1})) == 1
    # The estimate is the weight of a rendition in the job's progress.
    assert encode_seconds_estimate(plan["av1_1080p"], 3600, s) > encode_seconds_estimate(
        plan["posters"], 3600, s
    )


class Row:
    def __init__(self, name: str, status: str, progress: float) -> None:
        self.name, self.status, self.progress = name, status, progress


def test_job_progress_weights_renditions() -> None:
    rows: Any = [Row("a", "done", 0), Row("b", "running", 0.5), Row("c", "pending", 0)]
    assert job_progress(rows, {"a": 1, "b": 2, "c": 1}) == 0.5
    assert job_progress(rows, {"a": 3, "b": 0, "c": 1}) == 0.75


# ---- Playlists ----------------------------------------------------------------------------


def write_rendition(
    directory: Path, sizes: list[int], last: float = 4.004, first: float = 4.004
) -> None:
    directory.mkdir()
    (directory / "init.mp4").write_bytes(b"\0" * 800)
    lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-TARGETDURATION:4", '#EXT-X-MAP:URI="init.mp4"']
    for i, size in enumerate(sizes):
        (directory / f"seg_{i:05d}.m4s").write_bytes(b"\0" * size)
        length = last if i == len(sizes) - 1 else first if i == 0 else 4.004
        lines += [f"#EXTINF:{length},", f"seg_{i:05d}.m4s"]
    (directory / "index.m3u8").write_text("\n".join([*lines, "#EXT-X-ENDLIST", ""]))


def test_media_playlists_are_measured(tmp_path: Path) -> None:
    write_rendition(tmp_path / "v", [500_000, 1_000_000, 50_000], last=0.2)
    stats = hls.read_media_playlist(tmp_path / "v", "index.m3u8")
    assert stats.segments == 3
    assert stats.bytes == 800 + 1_550_000
    # The costliest full segment: 1 MB in 4.004 s; the short last one is not counted.
    assert stats.peak_kbps == 1999
    assert stats.avg_kbps == round((800 + 1_550_000) * 8 / 8.208 / 1000 + 0.5)


def test_the_short_first_segment_does_not_set_the_peak(tmp_path: Path) -> None:
    # 2 s first (D-076): 600 kB in 2 s would be 2.4 Mb/s, but it opens on a keyframe.
    write_rendition(tmp_path / "v", [600_000, 1_000_000, 500_000], first=2.0)
    stats = hls.read_media_playlist(tmp_path / "v", "index.m3u8")
    assert stats.peak_kbps == 1999
    assert stats.duration_sec == pytest.approx(10.008)
    # A one-segment rendition is measured on that segment.
    write_rendition(tmp_path / "one", [600_000], last=2.0)
    assert hls.read_media_playlist(tmp_path / "one", "index.m3u8").peak_kbps == 2404  # + init


def test_playlists_that_point_elsewhere_are_refused(tmp_path: Path) -> None:
    write_rendition(tmp_path / "v", [1000])
    text = (tmp_path / "v" / "index.m3u8").read_text()
    (tmp_path / "v" / "index.m3u8").write_text(text.replace("seg_00000.m4s", "../../etc/passwd"))
    with pytest.raises(hls.PlaylistError):
        hls.read_media_playlist(tmp_path / "v", "index.m3u8")
    (tmp_path / "v" / "index.m3u8").write_text(text.replace("#EXT-X-ENDLIST", ""))
    with pytest.raises(hls.PlaylistError):
        hls.read_media_playlist(tmp_path / "v", "index.m3u8")


def test_codec_strings_from_init_segments(tmp_path: Path) -> None:
    avc = tmp_path / "avc.mp4"
    # ... avcC box: size, type, version 1, profile 100 (High), compatibility 0, level 31.
    avc.write_bytes(b"\0\0\0\x08free" + b"\0\0\0\x13avcC\x01\x64\x00\x1f\xff" + b"\0" * 6)
    assert hls.video_codec(avc) == "avc1.64001f"
    av1 = tmp_path / "av1.mp4"
    # av1C: marker/version, profile 0 level 8 (4.0), main tier 8-bit.
    av1.write_bytes(b"\0\0\0\x10av1C\x81\x08\x0c\x00\0\0\0\0")
    assert hls.video_codec(av1) == "av01.0.08M.08"
    nothing = tmp_path / "none.mp4"
    nothing.write_bytes(b"\0" * 64)
    with pytest.raises(hls.PlaylistError):
        hls.video_codec(nothing)


def stats(peak: int, avg: int) -> hls.MediaStats:
    return hls.MediaStats("index.m3u8", "init.mp4", 10, 40.0, 1000, avg, peak)


def test_the_master_playlist() -> None:
    audio = [
        hls.AudioEntry(
            "audio_0",
            "en",
            "English",
            True,
            hls.MediaStats("lo.m3u8", "lo_init.mp4", 10, 40, 1, 66, 70),
            hls.MediaStats("hi.m3u8", "hi_init.mp4", 10, 40, 1, 131, 140),
        ),
        hls.AudioEntry(
            "audio_1",
            "yo",
            'Yorùbá "dub"',
            False,
            hls.MediaStats("lo.m3u8", "lo_init.mp4", 10, 40, 1, 65, 69),
            hls.MediaStats("hi.m3u8", "hi_init.mp4", 10, 40, 1, 130, 139),
        ),
    ]
    videos = [
        hls.VideoEntry("h264_240p", "avc1.4d401e", 426, 240, 23.976, 240, stats(380, 300)),
        hls.VideoEntry("h264_720p", "avc1.64001f", 1280, 720, 23.976, 720, stats(2400, 1500)),
        hls.VideoEntry("av1_720p", "av01.0.05M.08", 1280, 720, 23.976, 720, stats(1400, 900)),
    ]
    master = hls.master_playlist(videos, audio, 360)
    lines = master.splitlines()
    assert lines[0] == "#EXTM3U"
    assert (
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-lo",LANGUAGE="en",NAME="English",DEFAULT=YES,'
        'AUTOSELECT=YES,CHANNELS="2",URI="audio_0/lo.m3u8"'
    ) in lines
    assert any('LANGUAGE="yo",NAME="Yorùbá \'dub\'",DEFAULT=NO' in line for line in lines)
    assert (
        "#EXT-X-STREAM-INF:BANDWIDTH=450000,AVERAGE-BANDWIDTH=366000,"
        'CODECS="avc1.4d401e,mp4a.40.2",RESOLUTION=426x240,FRAME-RATE=23.976,AUDIO="aud-lo"'
    ) in lines
    assert lines[lines.index(next(x for x in lines if "RESOLUTION=1280x720" in x)) + 1] == (
        "h264_720p/index.m3u8"
    )
    assert 'CODECS="av01.0.05M.08,mp4a.40.2"' in master
    assert 'BANDWIDTH=2540000,AVERAGE-BANDWIDTH=1631000,CODECS="avc1.64001f' in master


def test_the_scrub_preview_track() -> None:
    vtt = hls.sprite_vtt(205, 2, (160, 90), 10, 10, 2)
    lines = vtt.splitlines()
    assert lines[0] == "WEBVTT"
    assert "00:00:00.000 --> 00:00:02.000" in lines
    assert "sprite_001.jpg#xywh=0,0,160,90" in lines
    assert "sprite_001.jpg#xywh=160,0,160,90" in lines
    assert "sprite_001.jpg#xywh=1440,810,160,90" in lines  # the 100th tile
    assert "sprite_002.jpg#xywh=0,0,160,90" in lines
    # 205 s at one tile every 2 s: 103 cues; the last is short, on sheet 2, third tile.
    assert lines[-2:] == ["00:03:24.000 --> 00:03:25.000", "sprite_002.jpg#xywh=320,0,160,90"]
    assert vtt.endswith("\n")

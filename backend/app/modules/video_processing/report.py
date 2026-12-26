"""The encode report (D-071): `python -m app.cli encode-report <file>` runs the whole plan for a
local video exactly as the pipeline does (sandbox, presets, ladder, storage), then reports per
rendition the encode time per minute of video (on the CPUs the pipeline gives it), the output
size and bitrates, and per quality the data an hour of viewing costs, measured and at the
bitrate caps. It then projects a film of `--film-minutes` (default 120): the wall-clock time
until the title can be published and until it is complete, with every rendition on its own
worker slot as the pipeline runs them (D-072), and the CPU-hours spent. Renditions run here
one after another so each is timed alone. Nothing is written to the database; everything stored
goes under `checks/` and is deleted afterwards."""

import json
import mimetypes
import os
import secrets
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from app.core.config import Settings
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.uploads.checks import VIDEO_TYPES, check
from app.modules.video_processing.plan import (
    AUDIO_HIGH_KBPS,
    AUDIO_LOW_KBPS,
    AUDIO_LOW_MAX_HEIGHT,
    PUBLISH_MAX_RUNG,
    renditions,
    source_from,
)
from app.modules.video_processing.service import (
    Context,
    _run_sync,
    cpus_for,
    display_name,
)


@dataclass
class Line:
    name: str
    stage: str
    publish: bool  # needed before the title can be published
    cpus: int
    what: str
    size: str
    encode_sec: float
    encode_sec_per_min: float
    mb: float
    avg_kbps: int | None
    peak_kbps: int | None
    cap_kbps: int | None


def gb_per_hour(kbps: float) -> float:
    return kbps * 1000 * 3600 / 8 / 1e9


def projection(lines: list[Line], film_minutes: float) -> dict[str, float | str]:
    """A film of `film_minutes`, every rendition on its own worker slot (D-072): H.264 and
    audio at once, published when the publish set is done, AV1 once all H.264 is done."""

    def seconds(line: Line) -> float:
        # Poster frames take the same time whatever the length; the rest grows with it.
        return line.encode_sec if line.name == "posters" else line.encode_sec_per_min * film_minutes

    h264 = [x for x in lines if x.stage == "h264"]
    av1 = [x for x in lines if x.stage == "av1"]
    publish = max((seconds(x) for x in h264 if x.publish), default=0)
    h264_done = max((seconds(x) for x in h264), default=0)
    av1_done = max((seconds(x) for x in av1), default=0)
    return {
        "film_minutes": film_minutes,
        "publishable_hours": round(publish / 3600, 2),
        "h264_complete_hours": round(h264_done / 3600, 2),
        "complete_hours": round((h264_done + av1_done) / 3600, 2),
        "cpu_hours_h264": round(sum(seconds(x) * x.cpus for x in h264) / 3600, 1),
        "cpu_hours_av1": round(sum(seconds(x) * x.cpus for x in av1) / 3600, 1),
        "slots_h264": _slots(h264),
        "slots_av1": _slots(av1),
    }


def _slots(lines: list[Line]) -> str:
    """Worker slots a stage uses at once, by CPUs: "5 x 2 CPU, 1 x 4 CPU"."""
    counts: dict[int, int] = {}
    for x in lines:
        counts[x.cpus] = counts.get(x.cpus, 0) + 1
    return ", ".join(f"{n} x {c} CPU" for c, n in sorted(counts.items()))


def encode_report(path: Path, settings: Settings, film_minutes: float = 120) -> dict[str, object]:
    storage, sandbox = Storage(settings), Sandbox(settings)
    content_type = mimetypes.guess_type(path.name)[0] or "video/mp4"
    if content_type not in VIDEO_TYPES:
        raise ValueError(f"{path.name}: {content_type} is not one of {', '.join(VIDEO_TYPES)}")
    run_id = f"report-{time.strftime('%Y%m%dT%H%M%S')}-{secrets.token_hex(3)}"
    key = f"checks/{run_id}/source"
    prefix = f"checks/{run_id}"
    storage.put_source(key, path, content_type)
    try:
        probe = sandbox.probe(storage.read_url(key, 600))
        checked = check(content_type, probe)
        source = source_from(checked.summary, checked.duration_sec)
        ctx = Context(
            job_id=run_id,
            asset_id=run_id,
            title_id="report",
            url_key=key,
            size=path.stat().st_size,
            prefix=prefix,
            source=source,
        )
        minutes = source.duration_sec / 60
        lines: list[Line] = []
        audio_avg = {"low": 0, "high": 0}
        for r in renditions(source):
            started = time.monotonic()
            result = _run_sync(ctx, r, storage, sandbox, settings, lambda _: None)
            seconds = round(time.monotonic() - started, 1)
            if r.kind == "audio":
                low, high = result.details["low"], result.details["high"]
                audio_avg["low"] = max(audio_avg["low"], low["avg_kbps"])
                audio_avg["high"] = max(audio_avg["high"], high["avg_kbps"])
                avg, peak = high["avg_kbps"], high["peak_kbps"]
            else:
                avg = result.stats.avg_kbps if result.stats else None
                peak = result.stats.peak_kbps if result.stats else None
            lines.append(
                Line(
                    name=r.name,
                    stage=r.stage,
                    publish=r.stage == "h264" and (r.kind != "video" or r.rung <= PUBLISH_MAX_RUNG),
                    cpus=cpus_for(r, settings),
                    what=display_name(r),
                    size=f"{r.width}x{r.height}" if r.kind == "video" else "",
                    encode_sec=seconds,
                    encode_sec_per_min=round(seconds / minutes, 1) if minutes else 0,
                    mb=round(result.bytes / 1e6, 2),
                    avg_kbps=avg,
                    peak_kbps=peak,
                    cap_kbps=r.maxrate_kbps or None,
                )
            )
        qualities = []
        for line in lines:
            if not line.name.startswith(("h264_", "av1_")) or line.avg_kbps is None:
                continue
            rung = int(line.name.split("_")[1].rstrip("p"))
            group = "low" if rung <= AUDIO_LOW_MAX_HEIGHT else "high"
            audio_cap = AUDIO_LOW_KBPS if group == "low" else AUDIO_HIGH_KBPS
            measured = line.avg_kbps + audio_avg[group]
            qualities.append(
                {
                    "rendition": line.name,
                    "measured_kbps": measured,
                    "measured_gb_per_hour": round(gb_per_hour(measured), 3),
                    "cap_gb_per_hour": round(gb_per_hour((line.cap_kbps or 0) + audio_cap), 3),
                }
            )
        return {
            "source": {
                "file": path.name,
                "duration_sec": round(source.duration_sec, 2),
                "width": source.width,
                "height": source.height,
                "fps": f"{source.fps.numerator}/{source.fps.denominator}",
                "audio_tracks": len(source.audio),
            },
            "settings": {
                "h264_preset": settings.video_h264_preset,
                "av1_preset": settings.video_av1_preset,
                "cpus": settings.sandbox_encode_cpus,
                "hd_cpus": settings.sandbox_encode_hd_cpus,
                "cpus_720p": settings.sandbox_encode_720p_cpus,
                "host_cpus": os.cpu_count(),
            },
            "renditions": [asdict(line) for line in lines],
            "qualities": qualities,
            "projection": projection(lines, film_minutes),
        }
    finally:
        storage.delete_media_prefix(prefix + "/")
        storage.delete(key)


def format_report(report: dict[str, object]) -> str:
    src = report["source"]
    out = [json.dumps({"source": src, "settings": report["settings"]}), ""]
    out.append(
        f"{'rendition':<12} {'size':>9} {'cpus':>4} {'encode s':>9} {'s/min':>7} {'MB':>8} "
        f"{'avg kbps':>9} {'peak kbps':>10} {'cap kbps':>9}"
    )
    for r in report["renditions"]:  # type: ignore[attr-defined]
        out.append(
            f"{r['name']:<12} {r['size']:>9} {r['cpus']:>4} {r['encode_sec']:>9} "
            f"{r['encode_sec_per_min']:>7} "
            f"{r['mb']:>8} {r['avg_kbps'] or '':>9} {r['peak_kbps'] or '':>10} "
            f"{r['cap_kbps'] or '':>9}"
        )
    out += [
        "",
        f"{'quality':<12} {'video+audio kbps':>17} {'GB/h measured':>14} {'GB/h at cap':>12}",
    ]
    for q in report["qualities"]:  # type: ignore[attr-defined]
        out.append(
            f"{q['rendition']:<12} {q['measured_kbps']:>17} {q['measured_gb_per_hour']:>14} "
            f"{q['cap_gb_per_hour']:>12}"
        )
    p = report.get("projection")
    if isinstance(p, dict):
        out += [
            "",
            f"A {p['film_minutes']:g}-minute film, one worker slot per rendition "
            f"(H.264 {p['slots_h264']}; AV1 {p['slots_av1']}):",
            f"  publishable after   {p['publishable_hours']} h",
            f"  all H.264 after     {p['h264_complete_hours']} h",
            f"  complete (AV1) after {p['complete_hours']} h",
            f"  CPU-hours           {p['cpu_hours_h264']} H.264 + {p['cpu_hours_av1']} AV1",
        ]
    return "\n".join(out)

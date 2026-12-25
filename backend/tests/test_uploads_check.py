"""The media check (D-070): ffprobe in the sandbox container on the uploaded file, through the
relay, then the declared type checked against what the file really is. The rules are tested
on probe output; the whole path on real files made with FFmpeg. Needs Docker and the sandbox
image (infra/sandbox); CI sets REQUIRE_SANDBOX=1 so a missing image fails instead of skips."""

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.uploads.checks import Rejected, check, ladder_for
from app.modules.uploads.service import check_upload
from tests.conftest import TEST_DATABASE_URL, Browser
from tests.test_uploads_api import OKADA, S, body, complete, put_parts
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as settings

# ---- Rules, on probe output -------------------------------------------------------------


def probe(fmt: str, *streams: dict[str, Any], duration: str = "95.0", **tags: str) -> Any:
    return {
        "format": {"format_name": fmt, "duration": duration, "bit_rate": "900000", "tags": tags},
        "streams": list(streams),
    }


H264 = {"codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720}
VP9 = {"codec_type": "video", "codec_name": "vp9", "width": 1280, "height": 720}
AAC = {"codec_type": "audio", "codec_name": "aac", "channels": 2}
OPUS = {"codec_type": "audio", "codec_name": "opus", "channels": 2}
MOV = "mov,mp4,m4a,3gp,3g2,mj2"
MKV = "matroska,webm"


@pytest.mark.parametrize(
    ("declared", "found"),
    [
        ("video/mp4", probe(MOV, H264, AAC, major_brand="isom")),
        ("video/quicktime", probe(MOV, H264, AAC, major_brand="qt  ")),
        ("video/quicktime", probe(MOV, H264, AAC, major_brand="mp42")),
        ("video/x-matroska", probe(MKV, H264, AAC)),
        ("video/webm", probe(MKV, VP9, OPUS)),
    ],
)
def test_files_that_are_what_they_say(declared: str, found: Any) -> None:
    checked = check(declared, found)
    assert (checked.width, checked.height, checked.duration_sec) == (1280, 720, 95.0)
    assert checked.summary["video"][0]["codec"] in ("h264", "vp9")


@pytest.mark.parametrize(
    ("declared", "found", "message"),
    [
        ("video/mp4", probe(MKV, H264, AAC), "Matroska file, not MP4"),
        ("video/mp4", probe(MOV, H264, AAC, major_brand="qt  "), "MOV file, not MP4"),
        ("video/x-matroska", probe(MOV, H264, AAC), "MP4 file, not MKV"),
        ("video/webm", probe(MKV, H264, AAC), "not WebM"),
        ("video/mp4", probe("avi", H264), "not MP4"),
        ("video/mp4", probe(MOV, AAC), "no video track"),
        (
            "video/mp4",
            probe(MOV, {**H264, "disposition": {"attached_pic": 1}}, AAC),
            "no video track",
        ),
        ("video/mp4", probe(MOV, H264, duration="1.2"), "too short"),
        ("video/mp4", probe(MOV, {**H264, "width": 0}), "no picture size"),
        ("video/avi", probe(MOV, H264), "MP4, MOV, MKV or WebM"),
    ],
)
def test_files_that_are_not(declared: str, found: Any, message: str) -> None:
    with pytest.raises(Rejected, match=message):
        check(declared, found)


def test_ladder_stops_at_the_source_height() -> None:
    h264 = [r["height"] for r in ladder_for(720) if r["codec"] == "h264"]
    assert h264 == [240, 360, 480, 720]
    assert [r["height"] for r in ladder_for(1080) if r["codec"] == "av1"] == [
        240,
        360,
        480,
        720,
        1080,
    ]
    # A tiny source still gets the lowest rung; 4K is not made (spec 7: flag, later).
    assert [r["height"] for r in ladder_for(144)] == [240, 240]
    assert max(r["height"] for r in ladder_for(2160)) == 1080
    assert all(r["maxrate_kbps"] > 0 and r["crf"] > 0 for r in ladder_for(1080))


# ---- The whole path, in the sandbox -----------------------------------------------------


def _sandbox_ready() -> bool:
    if not shutil.which("docker") or not shutil.which("ffmpeg"):
        return False
    image = os.environ.get("SANDBOX_IMAGE", "afterglow-media-sandbox:1")
    done = subprocess.run(  # noqa: S603
        ["docker", "image", "inspect", image],  # noqa: S607
        capture_output=True,
        check=False,
    )
    return done.returncode == 0


needs_sandbox = pytest.mark.skipif(
    not _sandbox_ready() and not os.environ.get("REQUIRE_SANDBOX"),
    reason="needs Docker, FFmpeg and the sandbox image (docker build -t "
    "afterglow-media-sandbox:1 infra/sandbox)",
)


def make_video(path: Path, *args: str) -> bytes:
    subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=426x240:rate=24",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440",
            "-t",
            "3",
            *args,
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


async def upload_and_check(
    editor: Browser, settings: Settings, data: bytes, **changes: Any
) -> tuple[str, Any, Any]:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, data, **changes))).json()
    etags = await put_parts(editor, u["id"], data)
    job = (await complete(editor, u["id"], data, etags)).json()
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        stage = await check_upload(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            settings,
            job["id"],
        )
        async with engine.connect() as conn:
            row = (
                await conn.execute(
                    text(
                        "SELECT j.stage, j.error, j.failed_stage, j.ladder, a.status, a.height, "
                        "a.probe FROM processing_jobs j JOIN media_assets a ON a.id = j.asset_id "
                        "WHERE j.id = :id"
                    ),
                    {"id": job["id"]},
                )
            ).one()
    finally:
        await engine.dispose()
    return stage, row, job


@needs_sandbox
async def test_a_real_video_is_checked_and_waits_to_encode(
    editor: Browser, queued: list[str], settings: Settings, tmp_path: Path
) -> None:
    data = make_video(tmp_path / "clip.mp4", "-c:v", "libx264", "-c:a", "aac")
    stage, row, _job = await upload_and_check(editor, settings, data, height=1080)
    assert stage == "waiting"
    assert row.stage == "waiting" and row.error is None
    assert row.status == "ready"
    # The sandbox's reading wins over the browser's (it said 1080).
    assert row.height == 240
    assert {r["height"] for r in row.ladder} == {240}
    assert row.probe["container"] == "MP4"
    assert row.probe["video"][0]["codec"] == "h264"
    listed = (await editor.get(f"{S}/jobs")).json()["items"][0]
    assert listed["stage"] == "waiting"
    assert listed["file"]["height"] == 240


@needs_sandbox
async def test_a_file_that_is_not_its_declared_type_is_rejected(
    editor: Browser, queued: list[str], settings: Settings, tmp_path: Path
) -> None:
    data = make_video(tmp_path / "clip.mkv", "-c:v", "libx264", "-c:a", "aac")
    stage, row, job = await upload_and_check(editor, settings, data, type="video/mp4")
    assert stage == "failed"
    assert row.failed_stage == "probe"
    assert row.status == "rejected"
    assert row.error == "This file is a Matroska file, not MP4."
    r = await editor.post(f"{S}/jobs/{job['id']}/retry")
    assert r.json()["error"]["code"] == "JOB_NOT_RETRYABLE"


@needs_sandbox
async def test_a_file_that_is_not_a_video_is_rejected(
    editor: Browser, queued: list[str], settings: Settings
) -> None:
    data = os.urandom(300_000)
    stage, row, _job = await upload_and_check(editor, settings, data)
    assert stage == "failed"
    assert row.status == "rejected"
    assert row.error == "This file is damaged or not a video we can read."


@needs_sandbox
async def test_a_sandbox_failure_can_be_retried(
    editor: Browser, queued: list[str], settings: Settings, tmp_path: Path
) -> None:
    data = make_video(tmp_path / "clip.webm", "-c:v", "libvpx-vp9", "-c:a", "libopus")
    broken = settings.model_copy(update={"sandbox_image": "afterglow-media-sandbox:missing"})
    stage, row, job = await upload_and_check(editor, broken, data, type="video/webm")
    assert stage == "failed"
    assert row.status == "checking"
    assert row.error == "Checking the file failed on our side. Retry in a moment."
    r = await editor.post(f"{S}/jobs/{job['id']}/retry")
    assert r.status_code == 200
    assert r.json()["stage"] == "probe"
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        stage = await check_upload(
            sessions, Storage(settings), Sandbox(settings), settings, job["id"]
        )
    finally:
        await engine.dispose()
    assert stage == "waiting"


@needs_sandbox
def test_the_sandbox_cannot_reach_the_network(settings: Settings) -> None:
    """The container has no network: only the relay socket, which serves one URL."""
    done = subprocess.run(  # noqa: S603
        [  # noqa: S607
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--read-only",
            "--user",
            "65534:65534",
            "--entrypoint",
            "sh",
            settings.sandbox_image,
            "-c",
            "id -u; touch /x 2>/dev/null && echo writable; "
            "ffprobe -v error -i http://1.1.1.1/ 2>&1 | head -1",
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    lines = done.stdout.splitlines()
    assert lines[0] == "65534"
    assert "writable" not in done.stdout
    assert any("unreachable" in line.lower() or "error" in line.lower() for line in lines[1:])

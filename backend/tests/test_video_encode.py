"""The encoder end to end (D-071): a real upload checked and encoded in the sandbox container,
stored in object storage, then read back and measured: aligned segments, loudness, the master
playlist with both codecs, extras, the title written back, renditions in parallel, the title
published before 1080p (D-072), and recovery (a failed rendition retried alone, a crashed one
made again, a busy rendition, a stalled job). Needs Docker, FFmpeg, the sandbox image and MinIO;
CI sets REQUIRE_SANDBOX=1."""

import asyncio
import json
import os
import re
import subprocess
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.sandbox import Sandbox, SandboxError
from app.integrations.storage import Storage
from app.modules.uploads.models import ProcessingJob
from app.modules.video_processing import service
from app.modules.video_processing.models import Rendition
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, Browser
from tests.test_uploads_api import OKADA, S
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as base_settings
from tests.test_uploads_check import needs_sandbox, upload_and_check

pytestmark = needs_sandbox
_ = base_settings


@pytest.fixture
def settings(base_settings: Settings, tmp_path: Path) -> Settings:
    # Fast presets: the tests check the pipeline, not the compression.
    return base_settings.model_copy(
        update={
            "video_h264_preset": "veryfast",
            "video_av1_preset": 12,
            "sandbox_encode_cpus": 2,
            "sandbox_encode_hd_cpus": 4,
            "sandbox_encode_720p_cpus": 3,
            "sandbox_scratch_dir": "/tmp/afterglow-scratch-test",  # noqa: S108
        }
    )


@pytest.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    e = create_async_engine(TEST_DATABASE_URL)
    yield e
    await e.dispose()


@pytest.fixture
async def redis() -> AsyncIterator[Redis]:
    r = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    yield r
    await r.aclose()


def make_film(path: Path, seconds: int = 9, size: str = "640x360", rate: int = 25) -> bytes:
    """A test film with two audio tracks of very different loudness, English and Yoruba."""
    subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"testsrc2=size={size}:rate={rate}",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:sample_rate=48000",
            "-filter_complex",
            "[1:a]volume=-30dB,aformat=channel_layouts=5.1[q];[2:a]volume=-3dB[l]",
            "-map",
            "0:v",
            "-map",
            "[q]",
            "-map",
            "[l]",
            "-t",
            str(seconds),
            "-metadata:s:a:0",
            "language=eng",
            "-metadata:s:a:1",
            "language=yor",
            "-disposition:a:1",
            "default",
            "-disposition:a:0",
            "0",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


STAGES = ("h264", "av1")


class Recorder:
    """Stands in for the queue: records (job, stage or rendition)."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    def __call__(self, job_id: str, what: str) -> None:
        self.calls.append((job_id, what))

    @property
    def stages(self) -> list[tuple[str, str]]:
        return [c for c in self.calls if c[1] in STAGES]

    @property
    def transcriptions(self) -> list[str]:
        return [c[1][4:] for c in self.calls if c[1].startswith("stt:")]


class CountingSandbox(Sandbox):
    """The real sandbox, counting FFmpeg runs, and failing any run whose arguments match."""

    def __init__(self, settings: Settings, fail_on: str | None = None) -> None:
        super().__init__(settings)
        self.fail_on = fail_on
        self.runs: list[str] = []
        self.cpus: dict[str, str] = {}

    def ffmpeg(self, url: str, args: list[str], **kwargs: Any) -> str:
        line = " ".join(args)
        self.runs.append(line)
        size = re.search(r"scale=(\d+:\d+),setsar=1,format", line)
        if size:
            self.cpus[size.group(1)] = kwargs["limits"].cpus
        if self.fail_on and self.fail_on in line:
            raise SandboxError("Conversion failed!")
        return super().ffmpeg(url, args, **kwargs)


async def run(
    engine: AsyncEngine,
    settings: Settings,
    redis: Redis,
    job_id: str,
    stage: str,
    sandbox: Sandbox | None = None,
    enqueue: Recorder | None = None,
    parallel: bool = True,
) -> str:
    """Plans the stage, then runs every rendition it queued (at once, as workers would, or one
    by one in plan order). Returns the job's stage afterwards."""
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    storage = Storage(settings)
    sandbox = sandbox or Sandbox(settings)
    queue = enqueue or Recorder()
    start = len(queue.calls)
    result = await service.run_stage(
        sessions, storage, sandbox, settings, redis, queue, job_id, stage
    )
    if result != stage:
        return result
    # Auto subtitles queued beside the stage (D-073) are not renditions: their own tests run them.
    names = [
        n
        for j, n in queue.calls[start:]
        if j == job_id and n not in STAGES and not n.startswith("stt:")
    ]

    async def one(name: str) -> str:
        return await service.run_rendition(
            sessions, storage, sandbox, settings, redis, queue, job_id, name
        )

    if parallel:
        await asyncio.gather(*(one(n) for n in names))
    else:
        for n in names:
            await one(n)
    return await job_stage(engine, job_id)


async def job_stage(engine: AsyncEngine, job_id: str) -> str:
    async with engine.connect() as conn:
        return str(
            (
                await conn.execute(
                    text("SELECT stage FROM processing_jobs WHERE id = :id"), {"id": job_id}
                )
            ).scalar_one()
        )


async def renditions(engine: AsyncEngine, job_id: str) -> dict[str, Rendition]:
    async with async_sessionmaker(engine)() as db:
        rows = (await db.scalars(select(Rendition).where(Rendition.job_id == job_id))).all()
        return {r.name: r for r in rows}


def download(storage: Storage, prefix: str, target: Path) -> Path:
    target.mkdir(parents=True, exist_ok=True)
    for key in storage.list_media(prefix):
        (target / key.rsplit("/", 1)[1]).write_bytes(storage.get_media(key))
    return target


def joined(directory: Path, playlist: str) -> Path:
    """The rendition as one fMP4 file: its init segment, then every media segment."""
    text_ = (directory / playlist).read_text()
    init = re.search(r'URI="([^"]+)"', text_)
    assert init
    names = [line for line in text_.splitlines() if line and not line.startswith("#")]
    out = directory / f"{playlist}.mp4"
    out.write_bytes(b"".join((directory / n).read_bytes() for n in [init.group(1), *names]))
    return out


def ffprobe(path: Path, *args: str) -> Any:
    done = subprocess.run(  # noqa: S603
        ["ffprobe", "-v", "error", "-of", "json", *args, str(path)],  # noqa: S607
        capture_output=True,
        check=True,
    )
    return json.loads(done.stdout)


def loudness(path: Path) -> float:
    done = subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            str(path),
            "-af",
            "ebur128",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        check=True,
    )
    summary = done.stderr.decode().rsplit("Summary:", 1)[1]
    match = re.search(r"I:\s+(-?[\d.]+) LUFS", summary)
    assert match
    return float(match.group(1))


async def checked_job(editor: Browser, settings: Settings, data: bytes) -> str:
    stage, _row, job = await upload_and_check(
        editor, settings, data, width=640, height=360, duration_sec=9
    )
    assert stage == "waiting"
    return str(job["id"])


async def test_a_film_is_encoded_published_then_given_av1(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = make_film(tmp_path / "film.mp4")
    job_id = await checked_job(editor, settings, data)
    storage = Storage(settings)

    queue = Recorder()
    assert await run(engine, settings, redis, job_id, "h264", enqueue=queue) == "av1"
    assert queue.stages == [(job_id, "av1")]
    rows = await renditions(engine, job_id)
    assert set(rows) == {
        "posters",
        "audio_0",
        "audio_1",
        "h264_240p",
        "h264_360p",
        "av1_240p",
        "av1_360p",
    }
    assert {n for n, r in rows.items() if r.status == "done"} == {
        "posters",
        "audio_0",
        "audio_1",
        "h264_240p",
        "h264_360p",
    }
    v360 = rows["h264_360p"]
    assert (v360.width, v360.height) == (640, 360)
    assert v360.codec_string and v360.codec_string.startswith("avc1.4d")  # Main below 720p
    assert v360.bytes and v360.avg_kbps and v360.peak_kbps and v360.encode_seconds
    assert v360.peak_kbps >= v360.avg_kbps
    assert rows["h264_240p"].width == 426

    # The title is published: playable, with the measured duration and size.
    async with engine.connect() as conn:
        title = (
            await conn.execute(
                text(
                    "SELECT duration_sec, runtime_min, video_width, video_height, quality, "
                    "video_ready_at, media_asset_id FROM titles WHERE id = :id"
                ),
                {"id": OKADA},
            )
        ).one()
        asset = (
            await conn.execute(
                text(
                    "SELECT a.id, a.media_prefix, a.published_at, a.extras FROM media_assets a "
                    "JOIN processing_jobs j ON j.asset_id = a.id WHERE j.id = :id"
                ),
                {"id": job_id},
            )
        ).one()
    assert title.duration_sec == pytest.approx(9, abs=0.1)
    assert title.runtime_min == 1
    assert (title.video_width, title.video_height, title.quality) == (640, 360, "SD")
    assert title.video_ready_at is not None and title.media_asset_id == asset.id
    assert asset.published_at is not None
    prefix = asset.media_prefix
    assert prefix == f"titles/{OKADA}/{asset.id}"

    master = storage.get_media(f"{prefix}/master.m3u8").decode()
    assert master.count("#EXT-X-STREAM-INF") == 2
    assert 'LANGUAGE="en",NAME="English",DEFAULT=NO' in master
    assert 'LANGUAGE="yo",NAME="Yorùbá",DEFAULT=YES' in master
    assert 'AUDIO="aud-lo"' in master and "av01" not in master
    assert "h264_240p/index.m3u8" in master and "h264_360p/index.m3u8" in master
    # Players read one ladder per codec (D-075); AV1's appears once that ladder is done.
    assert storage.get_media(f"{prefix}/master_h264.m3u8").decode() == master
    assert f"{prefix}/master_av1.m3u8" not in storage.list_media(prefix)

    # Segments line up across rungs, keyframe-first: 2 s first (D-076), then 4 s each.
    durations = {}
    for name in ("h264_240p", "h264_360p"):
        folder = download(storage, f"{prefix}/{name}/", tmp_path / name)
        durations[name] = re.findall(r"#EXTINF:([\d.]+)", (folder / "index.m3u8").read_text())
        frames = ffprobe(
            joined(folder, "index.m3u8"),
            "-select_streams",
            "v",
            "-skip_frame",
            "nokey",
            "-show_entries",
            "frame=pts_time",
        )["frames"]
        keys = [float(f["pts_time"]) for f in frames]
        # At 2 s, then every 4 s, from the first frame (whose time carries the B-frame delay).
        assert [round(k - keys[0], 2) for k in keys] == [0.0, 2.0, 6.0, 10.0][: len(keys)]
        assert len(keys) >= 3
    assert durations["h264_240p"] == durations["h264_360p"]
    # The test clip is 9 s: 2 + 4 + a 3 s tail.
    assert [float(d) for d in durations["h264_360p"]] == [2.0, 4.0, 3.0]

    # Both tracks are normalised to about -16 LUFS, whatever their level going in.
    for name in ("audio_0", "audio_1"):
        folder = download(storage, f"{prefix}/{name}/", tmp_path / name)
        hi = joined(folder, "hi.m3u8")
        stream = ffprobe(hi, "-show_streams")["streams"][0]
        assert (stream["codec_name"], stream["channels"]) == ("aac", 2)
        assert loudness(hi) == pytest.approx(-16, abs=1.0)
        assert rows[name].details["normalised"] is True
        assert rows[name].details["low"]["avg_kbps"] < rows[name].details["high"]["avg_kbps"]
    assert rows["audio_0"].details["loudness"]["input_i"] < -35

    # Extras: three posters, the scrub-preview sprite and its WebVTT.
    assert len(asset.extras["posters"]) == 3
    poster = storage.get_media(asset.extras["posters"][0])
    assert poster[:2] == b"\xff\xd8"
    vtt = storage.get_media(asset.extras["thumbnails"]).decode()
    assert vtt.startswith("WEBVTT")
    assert "sprite_001.jpg#xywh=0,0,160,90" in vtt
    assert asset.extras["sprite"]["interval_sec"] == 2

    # The Studio sees each rendition.
    listed = (await editor.get(f"{S}/jobs")).json()["items"][0]
    assert listed["stage"] == "av1"
    by_name = {r["name"]: r for r in listed["renditions"]}
    assert by_name["h264_360p"]["status"] == "done"
    assert by_name["av1_360p"]["status"] == "pending"

    # AV1, on its own queue, is added to the master playlist.
    assert await run(engine, settings, redis, job_id, "av1") == "ready"
    rows = await renditions(engine, job_id)
    assert all(r.status == "done" for r in rows.values())
    assert (rows["av1_360p"].codec_string or "").startswith("av01.0.")
    master = storage.get_media(f"{prefix}/master.m3u8").decode()
    assert master.count("#EXT-X-STREAM-INF") == 4
    assert master.index("h264_360p/") < master.index("av1_240p/")
    h264_only = storage.get_media(f"{prefix}/master_h264.m3u8").decode()
    av1_only = storage.get_media(f"{prefix}/master_av1.m3u8").decode()
    assert h264_only.count("#EXT-X-STREAM-INF") == 2 and "av01" not in h264_only
    assert av1_only.count("#EXT-X-STREAM-INF") == 2 and "avc1" not in av1_only
    assert "#EXT-X-MEDIA:TYPE=AUDIO" in av1_only
    async with engine.connect() as conn:
        job = (
            await conn.execute(
                text("SELECT stage, progress FROM processing_jobs WHERE id = :id"),
                {"id": job_id},
            )
        ).one()
    assert (job.stage, job.progress) == ("ready", 1.0)
    # A redelivered task finds nothing left to do.
    assert await run(engine, settings, redis, job_id, "av1") == "ready"


async def test_a_failed_rendition_is_retried_alone_and_a_crashed_one_redone(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = make_film(tmp_path / "film.mp4", seconds=5)
    job_id = await checked_job(editor, settings, data)

    failing = CountingSandbox(settings, fail_on="scale=640:360,setsar=1,format=yuv420p")
    assert (
        await run(engine, settings, redis, job_id, "h264", sandbox=failing, parallel=False)
        == "failed"
    )
    rows = await renditions(engine, job_id)
    assert rows["h264_360p"].status == "failed"
    assert rows["h264_360p"].error == "Encoding H.264 360p failed: Conversion failed."
    assert rows["h264_240p"].status == "done"
    listed = (await editor.get(f"{S}/jobs")).json()["items"][0]
    assert listed["stage"] == "failed"
    assert listed["error"] == "Encoding H.264 360p failed: Conversion failed."

    # Retry from the failed stage: the job goes back to h264, only the failed rendition resets.
    r = await editor.post(f"{S}/jobs/{job_id}/retry")
    assert r.status_code == 200
    assert r.json()["stage"] == "h264"
    assert queued[-1] == f"{job_id}:h264"
    rows = await renditions(engine, job_id)
    assert rows["h264_360p"].status == "pending"
    assert rows["posters"].status == "done"

    # Meanwhile a worker had died while making the 240p rung: it is made again too.
    async with async_sessionmaker(engine)() as db:
        await db.execute(
            update(Rendition)
            .where(Rendition.job_id == job_id, Rendition.name == "h264_240p")
            .values(status="running", progress=0.4)
        )
        await db.commit()

    counting = CountingSandbox(settings)
    assert await run(engine, settings, redis, job_id, "h264", sandbox=counting) == "av1"
    assert len(counting.runs) == 2
    assert set(counting.cpus) == {"426:240", "640:360"}
    rows = await renditions(engine, job_id)
    assert rows["h264_240p"].attempts == 2 and rows["h264_360p"].attempts == 2
    assert rows["posters"].attempts == 1 and rows["audio_0"].attempts == 1


async def test_a_busy_stage_and_a_stalled_job(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    data = make_film(tmp_path / "film.mp4", seconds=3)
    job_id = await checked_job(editor, settings, data)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    queue = Recorder()
    assert (
        await service.run_stage(
            sessions, Storage(settings), Sandbox(settings), settings, redis, queue, job_id, "h264"
        )
        == "h264"
    )
    assert ("h264_240p" in [n for _j, n in queue.calls]) and queue.stages == []
    # The same rendition queued twice: the copy finds it locked and does nothing.
    lock = service.StageLock(redis, job_id, "h264_240p")
    assert await lock.acquire()
    counting = CountingSandbox(settings)
    assert (
        await service.run_rendition(
            sessions, Storage(settings), counting, settings, redis, queue, job_id, "h264_240p"
        )
        == "busy"
    )
    assert counting.runs == []

    # A job whose worker vanished (no change for a while) is queued again, unless locked.
    async with sessions() as db:
        await db.execute(
            update(ProcessingJob)
            .where(ProcessingJob.id == job_id)
            .values(updated_at=datetime.now(UTC) - timedelta(hours=1))
        )
        await db.commit()
    queue = Recorder()
    queue = Recorder()
    assert await service.recover_stalled(sessions, redis, queue) == []
    await lock.release()
    assert await service.recover_stalled(sessions, redis, queue) == [job_id]
    assert queue.calls == [(job_id, "h264")]
    # A fresh job is left alone.
    async with sessions() as db:
        await db.execute(
            update(ProcessingJob)
            .where(ProcessingJob.id == job_id)
            .values(updated_at=datetime.now(UTC))
        )
        await db.commit()
    assert await service.recover_stalled(sessions, redis, Recorder()) == []


async def test_a_checked_upload_is_queued_for_encoding(
    editor: Browser, queued: list[str], settings: Settings, engine: AsyncEngine, tmp_path: Path
) -> None:
    from app.modules.uploads.service import check_upload
    from tests.test_uploads_api import body, complete, put_parts

    data = make_film(tmp_path / "film.mp4", seconds=3)
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, data))).json()
    etags = await put_parts(editor, u["id"], data)
    job = (await complete(editor, u["id"], data, etags)).json()
    queue = Recorder()
    stage = await check_upload(
        async_sessionmaker(engine, expire_on_commit=False),
        Storage(settings),
        Sandbox(settings),
        settings,
        job["id"],
        queue,
    )
    assert stage == "waiting"
    assert queue.calls == [(job["id"], "h264")]


async def test_a_replacement_wins_whichever_finishes_first(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    older = await checked_job(editor, settings, make_film(tmp_path / "a.mp4", seconds=3))
    newer = await checked_job(
        editor, settings, make_film(tmp_path / "b.mp4", seconds=4, size="854x480")
    )
    # The replacement finishes first, then the older upload: the title keeps the replacement.
    assert await run(engine, settings, redis, newer, "h264") == "av1"
    assert await run(engine, settings, redis, older, "h264") == "av1"
    async with engine.connect() as conn:
        title = (
            await conn.execute(
                text(
                    "SELECT t.video_height, j.id AS job FROM titles t "
                    "JOIN processing_jobs j ON j.asset_id = t.media_asset_id WHERE t.id = :id"
                ),
                {"id": OKADA},
            )
        ).one()
    assert (title.job, title.video_height) == (newer, 480)


async def test_the_title_is_published_before_1080p_which_runs_on_its_own_queue(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    from app.modules.video_processing.queue import queue_for

    data = make_film(tmp_path / "hd.mp4", seconds=3, size="1920x1080")
    stage, _row, job = await upload_and_check(
        editor, settings, data, width=1920, height=1080, duration_sec=3
    )
    assert stage == "waiting"
    job_id = str(job["id"])
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    storage = Storage(settings)
    counting = CountingSandbox(settings)
    queue = Recorder()
    assert (
        await service.run_stage(sessions, storage, counting, settings, redis, queue, job_id, "h264")
        == "h264"
    )
    names = [n for _j, n in queue.calls if not n.startswith("stt:")]
    assert names == [
        "posters",
        "audio_0",
        "audio_1",
        "h264_240p",
        "h264_360p",
        "h264_480p",
        "h264_720p",
        "h264_1080p",
    ]
    assert {queue_for(n) for n in names} == {"video_h264", "video_h264_hd"}
    assert queue_for("h264_1080p") == "video_h264_hd" and queue_for("av1_1080p") == "video_av1"

    async def one(name: str) -> str:
        return await service.run_rendition(
            sessions, storage, counting, settings, redis, queue, job_id, name
        )

    # Everything up to 720p, in parallel: the title is published without 1080p.
    await asyncio.gather(*(one(n) for n in names if n != "h264_1080p"))
    assert await job_stage(engine, job_id) == "h264"
    listed = (await editor.get(f"{S}/jobs")).json()["items"][0]
    assert listed["published"] is True and listed["stage"] == "h264"
    async with engine.connect() as conn:
        title = (
            await conn.execute(
                text(
                    "SELECT t.video_height, t.quality, t.video_ready_at, a.media_prefix "
                    "FROM titles t JOIN media_assets a ON a.id = t.media_asset_id "
                    "WHERE t.id = :id"
                ),
                {"id": OKADA},
            )
        ).one()
    assert (title.video_height, title.quality) == (720, "HD")
    assert title.video_ready_at is not None
    master = storage.get_media(f"{title.media_prefix}/master.m3u8").decode()
    assert master.count("#EXT-X-STREAM-INF") == 4 and "h264_1080p" not in master
    assert queue.stages == []

    # Then 1080p, with the HD rung's CPUs: added to the master playlist, AV1 queued.
    assert await one("h264_1080p") == "av1"
    assert counting.cpus["1920:1080"] == str(min(4, os.cpu_count() or 4))
    assert counting.cpus["1280:720"] == str(min(3, os.cpu_count() or 3))
    assert counting.cpus["854:480"] == "2"
    master = storage.get_media(f"{title.media_prefix}/master.m3u8").decode()
    assert master.count("#EXT-X-STREAM-INF") == 5 and "h264_1080p/index.m3u8" in master
    async with engine.connect() as conn:
        height = (
            await conn.execute(
                text("SELECT video_height FROM titles WHERE id = :id"), {"id": OKADA}
            )
        ).scalar_one()
    assert height == 1080
    assert queue.stages == [(job_id, "av1")]


async def test_an_episode_cut_is_published_to_its_episode(
    editor: Browser,
    queued: list[str],
    settings: Settings,
    engine: AsyncEngine,
    redis: Redis,
    tmp_path: Path,
) -> None:
    """D-079: the episode plays the cut, measured as a film's is; the series itself keeps no
    cut, and counts as having video for its publish check."""
    series = "ttl_0bc97af"
    async with engine.connect() as conn:
        episode = (
            await conn.execute(
                text(
                    "SELECT e.id FROM episodes e JOIN seasons s ON s.id = e.season_id "
                    "WHERE s.title_id = :t ORDER BY s.number, e.number LIMIT 1"
                ),
                {"t": series},
            )
        ).scalar_one()
        await conn.execute(
            text("UPDATE titles SET video_ready_at = NULL WHERE id = :t"), {"t": series}
        )
        await conn.commit()
    stage, _row, job = await upload_and_check(
        editor,
        settings,
        make_film(tmp_path / "ep.mp4", seconds=4),
        width=640,
        height=360,
        duration_sec=4,
        title_id=series,
        episode_id=episode,
    )
    assert stage == "waiting"
    assert await run(engine, settings, redis, job["id"], "h264") == "av1"
    async with engine.connect() as conn:
        ep = (
            await conn.execute(
                text(
                    "SELECT e.media_asset_id, e.duration_sec, e.runtime_min, e.video_ready_at, "
                    "a.episode_id FROM episodes e JOIN media_assets a ON a.id = e.media_asset_id "
                    "WHERE e.id = :e"
                ),
                {"e": episode},
            )
        ).one()
        title = (
            await conn.execute(
                text("SELECT media_asset_id, video_ready_at FROM titles WHERE id = :t"),
                {"t": series},
            )
        ).one()
    assert ep.episode_id == episode and ep.video_ready_at is not None
    assert 3.5 < ep.duration_sec < 4.5 and ep.runtime_min == 1
    assert title.media_asset_id is None and title.video_ready_at is not None

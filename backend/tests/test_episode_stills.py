"""Episode synopsis and stills (P1, D-104): the Studio edits an episode's synopsis; a producer
picks one of the cut's poster frames or uploads a picture, which the sandbox turns into three
16:9 WebP sizes under the public art prefix. Rules on probe output, the API with the worker
recorded, and the worker's whole path in the real sandbox. An allow and a deny case each."""

import base64
import hashlib
import subprocess
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.core.redis import create_redis
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.catalogue.stills import StillRejected, check_picture, make_still, still_args
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant, sql
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import new_title, staff
from tests.test_uploads_api import DATA, body
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as settings
from tests.test_uploads_check import needs_sandbox

_ = (queued, settings)

API = "/api/v1"
S = f"{API}/studio"
pytestmark = pytest.mark.usefixtures("queued")


# ---- Rules, on probe output -----------------------------------------------------------------


def picture(codec: str, width: int, height: int, **more: Any) -> dict[str, Any]:
    stream = {"codec_type": "video", "codec_name": codec, "width": width, "height": height}
    return {"format": {}, "streams": [{**stream, **more}]}


@pytest.mark.parametrize("codec", ["mjpeg", "png", "webp"])
def test_still_pictures_that_will_do(codec: str) -> None:
    found = check_picture(picture(codec, 1920, 1080), (640, 360))
    assert (found.width, found.height) == (1920, 1080)


@pytest.mark.parametrize(
    ("probe", "message"),
    [
        (picture("h264", 1920, 1080), "not a JPEG, PNG or WebP"),
        (picture("gif", 1920, 1080), "not a JPEG, PNG or WebP"),
        (picture("apng", 1920, 1080), "not a JPEG, PNG or WebP"),
        (picture("png", 1920, 1080, nb_frames="24"), "not an animation"),
        (picture("mjpeg", 600, 340), "at least 640x360"),
        (picture("png", 9000, 1080), "no wider or taller than"),
        ({"format": {}, "streams": []}, "not a JPEG, PNG or WebP"),
    ],
)
def test_pictures_that_will_not(probe: dict[str, Any], message: str) -> None:
    with pytest.raises(StillRejected, match=message):
        check_picture(probe, (640, 360))


def test_the_conversion_writes_three_sizes_and_reads_only_the_relay() -> None:
    args = still_args()
    assert args[args.index("-i") + 1] == "http://127.0.0.1:8080/media"
    assert args[args.index("-protocol_whitelist") + 1] == "http,tcp"
    outs = [a for a in args if a.startswith("/out/")]
    assert outs == ["/out/still-1280.webp", "/out/still-640.webp", "/out/still-320.webp"]


# ---- The API ------------------------------------------------------------------------------


@pytest.fixture
def stills(stack: Stack) -> list[tuple[str, str]]:
    """Still requests handed to a worker (recorded here, not run)."""
    jobs: list[tuple[str, str]] = []
    stack.app.state.still_enqueue = lambda episode_id, request: jobs.append((episode_id, request))
    return jobs


async def producer_series(stack: Stack) -> tuple[Browser, str, str]:
    """A creator's own draft series with one episode: (browser, title id, episode id)."""
    await seed()
    b = await stack.signup("maker@example.com", "Maker")
    await grant("maker@example.com", "creator")
    t = (await b.post(f"{S}/titles", json={"title": "Eko Rain", "kind": "series"})).json()
    r = await b.patch(
        f"{S}/titles/{t['id']}",
        json={
            "seasons": [
                {
                    "number": 1,
                    "episodes": [
                        {
                            "number": 1,
                            "title": "Rain",
                            "runtime_min": 30,
                            "synopsis": "  Tolu misses the last danfo home.  ",
                        }
                    ],
                }
            ]
        },
    )
    assert r.status_code == 200, r.text
    ep = r.json()["seasons"][0]["episodes"][0]
    assert ep["synopsis"] == "Tolu misses the last danfo home."
    assert ep["still"] == {
        "status": "none",
        "source": None,
        "src": None,
        "srcset": None,
        "error": "",
    }
    return b, t["id"], ep["id"]


async def test_an_episode_synopsis_is_kept_unless_sent(stack: Stack) -> None:
    b, title_id, eid = await producer_series(stack)

    def seasons(**ep: str) -> dict[str, object]:
        episode = {"id": eid, "number": 1, "title": "Rain", "runtime_min": 30, **ep}
        return {"seasons": [{"number": 1, "episodes": [episode]}]}

    r = await b.patch(f"{S}/titles/{title_id}", json=seasons())
    assert r.json()["seasons"][0]["episodes"][0]["synopsis"] == "Tolu misses the last danfo home."
    r = await b.patch(f"{S}/titles/{title_id}", json=seasons(synopsis="New words."))
    assert r.json()["seasons"][0]["episodes"][0]["synopsis"] == "New words."
    r = await b.patch(f"{S}/titles/{title_id}", json=seasons(synopsis="x" * 601))
    assert r.status_code == 422


def sha(data: bytes) -> str:
    return base64.b64encode(hashlib.sha256(data).digest()).decode()


def make_picture(path: Path, size: str = "1280x720", *args: str) -> bytes:
    subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"testsrc2=size={size}",
            "-frames:v",
            "1",
            *args,
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


async def upload_still(b: Browser, title_id: str, eid: str, data: bytes, kind: str) -> str:
    base = f"{S}/titles/{title_id}/episodes/{eid}/still"
    r = await b.post(
        f"{base}/upload", json={"content_type": kind, "size": len(data), "sha256": sha(data)}
    )
    assert r.status_code == 200, r.text
    u = r.json()
    assert u["key"].startswith(f"stills/{eid}/")
    async with httpx.AsyncClient() as http:
        put = await http.put(u["url"], content=data, headers=u["headers"])
    assert put.status_code == 200, put.text
    return str(u["key"])


async def test_an_upload_is_checked_against_its_size_and_checksum(
    stack: Stack, stills: list[tuple[str, str]], tmp_path: Path
) -> None:
    b, title_id, eid = await producer_series(stack)
    base = f"{S}/titles/{title_id}/episodes/{eid}/still"
    data = make_picture(tmp_path / "still.png")
    r = await b.post(
        f"{base}/upload",
        json={"content_type": "image/png", "size": 11 * 1024 * 1024, "sha256": sha(data)},
    )
    assert r.json()["error"]["code"] == "STILL_TOO_LARGE"
    r = await b.post(
        f"{base}/upload", json={"content_type": "image/gif", "size": 10, "sha256": sha(data)}
    )
    assert r.status_code == 422
    u = (
        await b.post(
            f"{base}/upload",
            json={"content_type": "image/png", "size": len(data), "sha256": sha(data)},
        )
    ).json()
    async with httpx.AsyncClient() as http:
        # Other bytes than the checksum named: storage refuses them.
        bad = await http.put(u["url"], content=data[:-1] + b"x", headers=u["headers"])
        assert bad.status_code >= 400
    r = await b.post(base, json={"source": "upload", "key": u["key"]})
    assert r.json()["error"]["code"] == "STILL_NOT_UPLOADED"
    # A key for another episode is refused before storage is asked.
    r = await b.post(base, json={"source": "upload", "key": "stills/ep_other/abcdefghijklmnopqr"})
    assert r.status_code == 422
    key = await upload_still(b, title_id, eid, data, "image/png")
    r = await b.post(base, json={"source": "upload", "key": key})
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "processing"
    assert [e for e, _r in stills] == [eid]


async def test_frames_come_only_from_the_episodes_own_cut(
    stack: Stack, stills: list[tuple[str, str]]
) -> None:
    b, title_id, eid = await producer_series(stack)
    r = await b.get(f"{S}/titles/{title_id}/episodes/{eid}/frames")
    assert r.json() == {"items": [], "expires_at": 0}
    r = await b.post(
        f"{S}/titles/{title_id}/episodes/{eid}/still", json={"source": "frame", "frame": 1}
    )
    assert r.json()["error"]["code"] == "STILL_NO_FRAME"
    assert stills == []


async def test_who_may_set_a_still(stack: Stack, stills: list[tuple[str, str]]) -> None:
    b, title_id, eid = await producer_series(stack)
    base = f"{S}/titles/{title_id}/episodes/{eid}"
    other = await stack.signup("other@example.com", "Other")
    await grant("other@example.com", "creator")
    assert (await other.get(f"{base}/frames")).status_code == 404
    assert (await other.delete(f"{base}/still")).status_code == 404
    viewer = await stack.signup("viewer@example.com", "Viewer")
    assert (await viewer.get(f"{base}/frames")).status_code == 403
    assert (await (await stack.browser()).get(f"{base}/frames")).status_code == 401
    # Another title's episode id is not found under this title.
    mine = await new_title(b, "Another")
    r = await b.get(f"{S}/titles/{mine['id']}/episodes/{eid}/frames")
    assert r.status_code == 404
    # An editor may set a still on any series.
    editor = await staff(stack, "ed@example.com", "editor")
    assert (await editor.delete(f"{base}/still")).status_code == 204


# ---- The worker, in the sandbox -------------------------------------------------------------


async def run_worker(settings: Settings, eid: str, request: str) -> str:
    engine = create_async_engine(TEST_DATABASE_URL)
    redis = create_redis(settings)
    try:
        return await make_still(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            redis,
            eid,
            request,
        )
    finally:
        await redis.aclose()
        await engine.dispose()


async def episode_row(eid: str) -> Any:
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        async with engine.connect() as conn:
            return (
                await conn.execute(
                    text(
                        "SELECT still_key, still_source, still_status, still_error, "
                        "still_pending FROM episodes WHERE id = :id"
                    ),
                    {"id": eid},
                )
            ).one()
    finally:
        await engine.dispose()


@needs_sandbox
async def test_an_uploaded_picture_becomes_three_webp_stills(
    stack: Stack, stills: list[tuple[str, str]], settings: Settings, tmp_path: Path
) -> None:
    b, title_id, eid = await producer_series(stack)
    base = f"{S}/titles/{title_id}/episodes/{eid}/still"
    key = await upload_still(
        b, title_id, eid, make_picture(tmp_path / "s.jpg", "1600x900"), "image/jpeg"
    )
    await b.post(base, json={"source": "upload", "key": key})
    [(_e, request)] = stills
    assert await run_worker(settings, eid, request) == "ready"
    row = await episode_row(eid)
    assert (row.still_status, row.still_source, row.still_pending) == ("ready", "upload", None)
    assert row.still_key.startswith(f"art/{title_id}/{eid}/")
    storage = Storage(settings)
    stored = storage.list_media(row.still_key)
    assert sorted(stored) == [f"{row.still_key}-{w}.webp" for w in (1280, 320, 640)]
    # The upload itself is gone once used.
    assert storage.head(key) is None
    studio = (await b.get(f"{S}/titles/{title_id}")).json()
    still = studio["seasons"][0]["episodes"][0]["still"]
    assert still["status"] == "ready"
    assert still["src"].endswith(f"/a/{row.still_key}-640.webp")
    assert "320w" in still["srcset"] and "1280w" in still["srcset"]
    # A stale request (an older job) changes nothing.
    assert await run_worker(settings, eid, "0000000000000000") == "stale"
    # Removing it deletes the files.
    assert (await b.delete(base)).status_code == 204
    assert storage.list_media(row.still_key) == {}
    assert (await episode_row(eid)).still_status == "none"


@needs_sandbox
async def test_a_frame_of_the_cut_becomes_the_still(
    stack: Stack, stills: list[tuple[str, str]], settings: Settings, tmp_path: Path
) -> None:
    b, title_id, eid = await producer_series(stack)
    storage = Storage(settings)
    frame = make_picture(tmp_path / "poster_1.jpg", "1280x720")
    prefix = f"titles/{title_id}/asset_still_test"
    storage.put_media(f"{prefix}/posters/poster_1.jpg", frame, "image/jpeg", "no-store")
    r = await b.post(f"{S}/uploads", json=body(title_id, DATA, episode_id=eid))
    assert r.status_code == 201, r.text
    await sql(
        "INSERT INTO media_assets (id, title_id, upload_id, episode_id, bucket, storage_key, "
        "filename, size, content_type, sha256, status, duration_sec, width, height, "
        "rights_basis, licence_title_id, media_prefix, extras) "
        "VALUES ('asset_still_test', :t, :u, :e, 'b', 'k-still', 'f.mp4', 1, 'video/mp4', "
        "repeat('0', 64), 'ready', 60, 1280, 720, 'owner', :t, :p, "
        "jsonb_build_object('posters', jsonb_build_array(CAST(:k AS text))))",
        t=title_id,
        u=r.json()["id"],
        e=eid,
        p=prefix,
        k=f"{prefix}/posters/poster_1.jpg",
    )
    await sql("UPDATE episodes SET media_asset_id = 'asset_still_test' WHERE id = :e", e=eid)
    frames = (await b.get(f"{S}/titles/{title_id}/episodes/{eid}/frames")).json()
    assert [f["index"] for f in frames["items"]] == [1]
    assert "/m/" in frames["items"][0]["url"]
    assert frames["items"][0]["url"].endswith("/posters/poster_1.jpg")
    r = await b.post(
        f"{S}/titles/{title_id}/episodes/{eid}/still", json={"source": "frame", "frame": 1}
    )
    assert r.status_code == 202, r.text
    [(_e, request)] = stills
    assert await run_worker(settings, eid, request) == "ready"
    assert (await episode_row(eid)).still_source == "frame"


@needs_sandbox
async def test_a_file_that_is_not_a_picture_fails_with_a_reason(
    stack: Stack, stills: list[tuple[str, str]], settings: Settings
) -> None:
    b, title_id, eid = await producer_series(stack)
    key = await upload_still(b, title_id, eid, b"not a picture at all" * 50, "image/png")
    await b.post(
        f"{S}/titles/{title_id}/episodes/{eid}/still", json={"source": "upload", "key": key}
    )
    [(_e, request)] = stills
    assert await run_worker(settings, eid, request) == "failed"
    row = await episode_row(eid)
    assert row.still_status == "failed" and row.still_key is None
    assert row.still_error


async def test_viewers_see_an_episodes_still_on_the_title_page(stack: Stack) -> None:
    await seed()
    kano = "ttl_0bc97af"
    viewer = await stack.browser()
    detail = (await viewer.get(f"{API}/titles/{kano}")).json()
    first = detail["seasons"][0]["episodes"][0]
    assert first["still"] is None and first["still_srcset"] is None
    key = f"art/{kano}/{first['id']}/0123456789abcdef"
    await sql(
        "UPDATE episodes SET still_key = :k, still_status = 'ready' WHERE id = :e",
        k=key,
        e=first["id"],
    )
    await stack.app.state.redis.flushdb()
    first = (await viewer.get(f"{API}/titles/{kano}")).json()["seasons"][0]["episodes"][0]
    assert first["still"].endswith(f"/a/{key}-640.webp")
    assert first["still_srcset"].count("w,") == 2

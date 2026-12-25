"""Studio direct upload (Increment 6, D-070), against real MinIO: who may upload, the rights
declaration, quota, per-part checksums, resume, completion with Idempotency-Key, expiry, jobs
and retry. The sandboxed media check is in test_uploads_check.py."""

import base64
import hashlib
import os
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.storage import Storage
from app.modules.uploads.service import expire_uploads
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, make_settings, sql
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import new_title, staff

API = "/api/v1"
S = f"{API}/studio"
OKADA = "ttl_05gmhx8"
MiB = 1024 * 1024
PART = 5 * MiB
TEST_BUCKET = os.environ.get("TEST_S3_BUCKET_UPLOADS", "afterglow-test-uploads")


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        s3_endpoint_url=os.environ.get("TEST_S3_ENDPOINT_URL", "http://localhost:9000"),
        s3_bucket_uploads=TEST_BUCKET,
        s3_bucket_media="afterglow-test-media",
        upload_part_size=PART,
        # 10,000 parts of 5 MiB.
        upload_max_bytes=40 * 1024**3,
        upload_quota_bytes=8 * MiB,
    )


@pytest.fixture
async def queued(stack: Stack, settings: Settings) -> list[str]:
    """Jobs handed to a worker (recorded here, not run): the job id, then ":stage" for any
    stage but the media check."""
    Storage(settings).ensure_buckets()
    jobs: list[str] = []
    stack.app.state.media_enqueue = lambda job_id, stage: jobs.append(
        job_id if stage == "probe" else f"{job_id}:{stage}"
    )
    return jobs


def body(title_id: str, data: bytes, **changes: Any) -> dict[str, Any]:
    b: dict[str, Any] = {
        "title_id": title_id,
        "filename": "film.mp4",
        "size": len(data),
        "type": "video/mp4",
        "duration_sec": 95.5,
        "width": 1920,
        "height": 1080,
        "rights_basis": "owner",
        "rights_confirmed": True,
    }
    b.update(changes)
    return b


def parts_of(data: bytes) -> list[bytes]:
    return [data[i : i + PART] for i in range(0, len(data), PART)]


def b64sha(data: bytes) -> str:
    return base64.b64encode(hashlib.sha256(data).digest()).decode()


def whole_sha(data: bytes) -> str:
    """What the browser computes: SHA-256 of the parts' SHA-256 digests."""
    return hashlib.sha256(b"".join(hashlib.sha256(p).digest() for p in parts_of(data))).hexdigest()


async def put_parts(
    b: Browser, upload_id: str, data: bytes, numbers: list[int] | None = None
) -> dict[int, str]:
    chunks = parts_of(data)
    wanted = numbers or list(range(1, len(chunks) + 1))
    r = await b.post(
        f"{S}/uploads/{upload_id}/parts",
        json={
            "parts": [
                {"number": n, "sha256": hashlib.sha256(chunks[n - 1]).hexdigest()} for n in wanted
            ]
        },
    )
    assert r.status_code == 200, r.text
    etags: dict[int, str] = {}
    async with httpx.AsyncClient() as http:
        for p in r.json()["parts"]:
            chunk = chunks[p["number"] - 1]
            put = await http.put(
                p["url"],
                content=chunk,
                headers={"x-amz-checksum-sha256": b64sha(chunk)},
            )
            assert put.status_code == 200, put.text
            etags[p["number"]] = put.headers["etag"].strip('"')
    return etags


async def complete(
    b: Browser, upload_id: str, data: bytes, etags: dict[int, str], key: str = "k-1", **kw: Any
) -> Any:
    payload = {
        "sha256": kw.pop("sha256", whole_sha(data)),
        "parts": [{"number": n, "etag": e} for n, e in sorted(etags.items())],
    }
    return await b.post(
        f"{S}/uploads/{upload_id}/complete", json=payload, headers={"Idempotency-Key": key}
    )


DATA = os.urandom(PART) + os.urandom(1000)


@pytest.fixture
async def editor(stack: Stack) -> Browser:
    await seed()
    return await staff(stack, "ed@example.com", "editor")


# ---- Access -----------------------------------------------------------------------------


async def test_guests_and_viewers_cannot_upload(stack: Stack, queued: list[str]) -> None:
    await seed()
    guest = await stack.browser()
    assert (await guest.post(f"{S}/uploads", json=body(OKADA, DATA))).status_code == 401
    assert (await guest.get(f"{S}/jobs")).status_code == 401
    viewer = await stack.signup("viewer@example.com", "Viewer")
    r = await viewer.post(f"{S}/uploads", json=body(OKADA, DATA))
    assert r.status_code == 403
    assert (await viewer.get(f"{S}/jobs")).status_code == 403
    # A moderator sees jobs but cannot upload.
    mod = await staff(stack, "mod@example.com", "moderator")
    assert (await mod.get(f"{S}/jobs")).status_code == 200
    assert (await mod.post(f"{S}/uploads", json=body(OKADA, DATA))).status_code == 403


async def test_editor_uploads_to_any_title(editor: Browser, queued: list[str]) -> None:
    r = await editor.post(f"{S}/uploads", json=body(OKADA, DATA))
    assert r.status_code == 201, r.text
    u = r.json()
    assert u["part_size"] == PART
    assert [p["done"] for p in u["parts"]] == [False, False]
    etags = await put_parts(editor, u["id"], DATA)
    r = await complete(editor, u["id"], DATA, etags)
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["stage"] == "probe"
    assert job["file"]["sha256"] == whole_sha(DATA)
    assert job["file"]["size"] == len(DATA)
    assert {r["height"] for r in job["ladder"]} == {240, 360, 480, 720, 1080}
    assert queued == [job["id"]]
    listed = (await editor.get(f"{S}/jobs")).json()["items"]
    assert [j["id"] for j in listed] == [job["id"]]
    title = (await editor.get(f"{S}/titles/{OKADA}")).json()
    assert title["job_id"] == job["id"]


async def test_creators_upload_only_to_their_own_unpublished_titles(
    editor: Browser, stack: Stack, queued: list[str]
) -> None:
    creator = await staff(stack, "maker@example.com", "creator")
    other = await staff(stack, "other@example.com", "creator")
    mine = await new_title(creator, "Ɗan Ƙauye")
    # Someone else's title, or a published one, is not theirs to upload to.
    assert (await creator.post(f"{S}/uploads", json=body(OKADA, DATA))).status_code == 404
    assert (await other.post(f"{S}/uploads", json=body(mine["id"], DATA))).status_code == 404
    r = await creator.post(f"{S}/uploads", json=body(mine["id"], DATA))
    assert r.status_code == 201, r.text
    # Nor can another creator see or continue their upload.
    upload_id = r.json()["id"]
    assert (await other.get(f"{S}/uploads/{upload_id}")).status_code == 404
    r = await other.post(
        f"{S}/uploads/{upload_id}/parts", json={"parts": [{"number": 1, "sha256": "0" * 64}]}
    )
    assert r.status_code == 404
    etags = await put_parts(creator, upload_id, DATA)
    assert (await complete(creator, upload_id, DATA, etags)).status_code == 200
    # Their jobs list shows only their titles; an editor sees all.
    assert len((await creator.get(f"{S}/jobs")).json()["items"]) == 1
    assert (await other.get(f"{S}/jobs")).json()["items"] == []
    await sql("UPDATE titles SET status = 'published' WHERE id = :id", id=mine["id"])
    r = await creator.post(f"{S}/uploads", json=body(mine["id"], DATA, filename="v2.mp4"))
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"


# ---- Validation, rights and quota -------------------------------------------------------


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"type": "video/avi"}, "UPLOAD_TYPE"),
        ({"type": "application/octet-stream"}, "UPLOAD_TYPE"),
        ({"size": 0}, "UPLOAD_SIZE"),
        ({"size": 51 * 1024**3}, "UPLOAD_SIZE"),
        ({"duration_sec": 0}, "UPLOAD_PROBE"),
        ({"width": 0}, "UPLOAD_PROBE"),
        ({"rights_confirmed": False}, "UPLOAD_RIGHTS"),
        ({"rights_basis": "found_online"}, "UPLOAD_RIGHTS"),
    ],
)
async def test_upload_is_refused_before_storage(
    editor: Browser, queued: list[str], changes: dict[str, Any], code: str
) -> None:
    r = await editor.post(f"{S}/uploads", json=body(OKADA, DATA, **changes))
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == code


async def test_rights_declaration_is_stored_with_the_licence(
    editor: Browser, queued: list[str]
) -> None:
    r = await editor.post(f"{S}/uploads", json=body(OKADA, DATA, rights_basis="licensed"))
    upload_id = r.json()["id"]
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT u.rights_basis, u.rights_confirmed_at, u.licence_title_id, "
                    "u.licence_snapshot, l.licence_type FROM upload_sessions u "
                    "JOIN licences l ON l.title_id = u.licence_title_id WHERE u.id = :id"
                ),
                {"id": upload_id},
            )
        ).one()
        audit = (
            await conn.execute(
                text("SELECT details FROM audit_logs WHERE action = 'upload.started'")
            )
        ).scalar_one()
    await engine.dispose()
    assert row.rights_basis == "licensed"
    assert row.rights_confirmed_at is not None
    assert row.licence_title_id == OKADA
    assert row.licence_snapshot["licence_type"] == row.licence_type
    assert audit["rights"] == "licensed"


async def test_creator_quota_is_enforced_at_start(
    editor: Browser, stack: Stack, queued: list[str]
) -> None:
    creator = await staff(stack, "maker@example.com", "creator")
    mine = await new_title(creator)
    # 8 MiB quota: one 5 MiB+ upload fits, a second open one does not.
    assert (await creator.post(f"{S}/uploads", json=body(mine["id"], DATA))).status_code == 201
    r = await creator.post(f"{S}/uploads", json=body(mine["id"], DATA, filename="b.mp4"))
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UPLOAD_QUOTA"
    assert "storage left" in r.json()["error"]["message"]
    # Editors have no quota.
    for name in ("a.mp4", "b.mp4", "c.mp4"):
        r = await editor.post(f"{S}/uploads", json=body(OKADA, DATA, filename=name))
        assert r.status_code == 201


# ---- Resume, checksums, completion ------------------------------------------------------


async def test_same_file_resumes_its_upload(editor: Browser, queued: list[str]) -> None:
    first = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    await put_parts(editor, first["id"], DATA, [1])
    # After a reload: choosing the same file again returns the same upload, part 1 done.
    r = await editor.post(f"{S}/uploads", json=body(OKADA, DATA))
    assert r.status_code == 200
    again = r.json()
    assert again["id"] == first["id"]
    assert [p["done"] for p in again["parts"]] == [True, False]
    # With what a resume needs to complete: the stored part's ETag and SHA-256.
    assert again["parts"][0]["sha256"] == hashlib.sha256(DATA[:PART]).hexdigest()
    assert again["parts"][0]["etag"]
    assert again["parts"][1]["etag"] is None
    status = (await editor.get(f"{S}/uploads/{first['id']}")).json()
    assert [p["done"] for p in status["parts"]] == [True, False]
    # A different file starts a new upload.
    other = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA, filename="x.mp4"))).json()
    assert other["id"] != first["id"]


async def refusal(
    http: httpx.AsyncClient, url: str, content: bytes, headers: dict[str, str]
) -> int | None:
    """The status storage answers a part PUT with, or None if it cut the connection first.

    Storage may answer a refusal and close the connection while a large body is still being
    sent, so the client sees the connection end instead of the answer. Either way nothing is
    stored, which the callers check.
    """
    try:
        return (await http.put(url, content=content, headers=headers)).status_code
    except (httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError):
        return None


async def test_storage_refuses_bytes_that_do_not_match_the_signed_checksum(
    editor: Browser, queued: list[str]
) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    chunk = DATA[:PART]
    digest = hashlib.sha256(chunk).digest()
    r = await editor.post(
        f"{S}/uploads/{u['id']}/parts", json={"parts": [{"number": 1, "sha256": digest.hex()}]}
    )
    url = r.json()["parts"][0]["url"]
    good = base64.b64encode(digest).decode()
    async with httpx.AsyncClient() as http:
        # Changed bytes with the declared checksum: storage refuses them.
        assert await refusal(http, url, b"x" + chunk[1:], {"x-amz-checksum-sha256": good}) in (
            400,
            None,
        )
        # Another checksum than the one signed: the signature does not match.
        other = base64.b64encode(hashlib.sha256(b"x").digest()).decode()
        forged = await http.put(url, content=b"x", headers={"x-amz-checksum-sha256": other})
        assert forged.status_code == 403
        # No checksum at all.
        assert await refusal(http, url, chunk, {}) in (400, 403, None)
    status = (await editor.get(f"{S}/uploads/{u['id']}")).json()
    assert [p["done"] for p in status["parts"]] == [False, False]


async def test_completion_checks_every_part_and_the_checksum(
    editor: Browser, queued: list[str]
) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    etags = await put_parts(editor, u["id"], DATA, [1])
    r = await complete(editor, u["id"], DATA, etags)
    assert r.json()["error"]["code"] == "UPLOAD_INCOMPLETE"
    etags.update(await put_parts(editor, u["id"], DATA, [2]))
    wrong = dict(etags)
    wrong[2] = "0" * 32
    r = await complete(editor, u["id"], DATA, wrong)
    assert r.json()["error"]["code"] == "UPLOAD_INCOMPLETE"
    r = await complete(editor, u["id"], DATA, etags, sha256="ab" * 32)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UPLOAD_CHECKSUM"
    # No Idempotency-Key.
    r = await editor.post(
        f"{S}/uploads/{u['id']}/complete",
        json={"sha256": whole_sha(DATA), "parts": [{"number": 1, "etag": etags[1]}]},
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    assert queued == []


async def test_declared_size_must_match_the_parts(editor: Browser, queued: list[str]) -> None:
    # Declares one byte more than it sends: the last part is short.
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA, size=len(DATA) + 1))).json()
    etags = await put_parts(editor, u["id"], DATA)
    r = await complete(editor, u["id"], DATA, etags)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UPLOAD_INCOMPLETE"


async def test_completion_is_idempotent(editor: Browser, queued: list[str]) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    etags = await put_parts(editor, u["id"], DATA)
    first = await complete(editor, u["id"], DATA, etags, key="same")
    again = await complete(editor, u["id"], DATA, etags, key="same")
    assert first.status_code == again.status_code == 200
    assert first.json()["id"] == again.json()["id"]
    assert len(queued) == 1
    # Another key for an upload already complete is refused.
    other = await complete(editor, u["id"], DATA, etags, key="different")
    assert other.status_code == 409
    assert other.json()["error"]["code"] == "UPLOAD_COMPLETED"
    # And so is asking for more part URLs.
    r = await editor.post(
        f"{S}/uploads/{u['id']}/parts", json={"parts": [{"number": 1, "sha256": "0" * 64}]}
    )
    assert r.json()["error"]["code"] == "UPLOAD_CLOSED"


async def test_expired_uploads_are_closed_and_aborted(
    editor: Browser, queued: list[str], settings: Settings
) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    etags = await put_parts(editor, u["id"], DATA)
    await sql(
        "UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE id = :id",
        id=u["id"],
    )
    r = await complete(editor, u["id"], DATA, etags)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "UPLOAD_CLOSED"
    # Choosing the file again starts a new upload, not the expired one.
    again = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    assert again["id"] != u["id"]
    # The hourly task aborts it in storage and marks it expired.
    engine = create_async_engine(TEST_DATABASE_URL)
    ended = await expire_uploads(
        async_sessionmaker(engine, expire_on_commit=False), Storage(settings)
    )
    await engine.dispose()
    assert ended == 1
    status = (await editor.get(f"{S}/uploads/{u['id']}")).json()
    assert [p["done"] for p in status["parts"]] == [False, False]
    assert (
        await editor.post(
            f"{S}/uploads/{u['id']}/parts", json={"parts": [{"number": 1, "sha256": "0" * 64}]}
        )
    ).status_code == 409


async def test_cancel_aborts_the_upload(editor: Browser, queued: list[str]) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    await put_parts(editor, u["id"], DATA, [1])
    assert (await editor.delete(f"{S}/uploads/{u['id']}")).status_code == 204
    assert (await editor.delete(f"{S}/uploads/{u['id']}")).status_code == 409
    status = (await editor.get(f"{S}/uploads/{u['id']}")).json()
    assert [p["done"] for p in status["parts"]] == [False, False]


async def test_part_numbers_must_be_in_the_upload(editor: Browser, queued: list[str]) -> None:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    r = await editor.post(
        f"{S}/uploads/{u['id']}/parts", json={"parts": [{"number": 3, "sha256": "0" * 64}]}
    )
    assert r.status_code == 422
    r = await editor.post(
        f"{S}/uploads/{u['id']}/parts", json={"parts": [{"number": 1, "sha256": "nothex"}]}
    )
    assert r.status_code == 422


# ---- Jobs and retry ---------------------------------------------------------------------


async def uploaded(editor: Browser) -> dict[str, Any]:
    u = (await editor.post(f"{S}/uploads", json=body(OKADA, DATA))).json()
    etags = await put_parts(editor, u["id"], DATA)
    return dict((await complete(editor, u["id"], DATA, etags)).json())


async def test_only_failed_jobs_can_be_retried(
    editor: Browser, stack: Stack, queued: list[str]
) -> None:
    job = await uploaded(editor)
    r = await editor.post(f"{S}/jobs/{job['id']}/retry")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "JOB_NOT_FAILED"
    # A check that failed on our side can be retried; the job goes back to that stage.
    await sql(
        "UPDATE processing_jobs SET stage = 'failed', failed_stage = 'probe', "
        "error = 'Checking the file failed on our side.' WHERE id = :id",
        id=job["id"],
    )
    failed = (await editor.get(f"{S}/jobs")).json()["items"][0]
    assert failed["stage"] == "failed"
    assert failed["error"].startswith("Checking the file failed")
    viewer = await stack.signup("viewer@example.com", "Viewer")
    assert (await viewer.post(f"{S}/jobs/{job['id']}/retry")).status_code == 403
    creator = await staff(stack, "maker@example.com", "creator")
    assert (await creator.post(f"{S}/jobs/{job['id']}/retry")).status_code == 404
    r = await editor.post(f"{S}/jobs/{job['id']}/retry")
    assert r.status_code == 200, r.text
    assert r.json()["stage"] == "probe"
    assert r.json()["error"] is None
    assert queued == [job["id"], job["id"]]
    # A file the check rejected cannot be retried: a corrected one must be uploaded.
    await sql(
        "UPDATE processing_jobs SET stage = 'failed', failed_stage = 'probe' WHERE id = :id",
        id=job["id"],
    )
    await sql("UPDATE media_assets SET status = 'rejected'")
    r = await editor.post(f"{S}/jobs/{job['id']}/retry")
    assert r.json()["error"]["code"] == "JOB_NOT_RETRYABLE"
    assert (await editor.post(f"{S}/jobs/job_missing/retry")).status_code == 404


async def test_upload_actions_are_audit_logged(editor: Browser, queued: list[str]) -> None:
    await uploaded(editor)
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        actions = (
            (
                await conn.execute(
                    text(
                        "SELECT action FROM audit_logs WHERE action LIKE 'upload.%' "
                        "ORDER BY created_at"
                    )
                )
            )
            .scalars()
            .all()
        )
    await engine.dispose()
    assert actions == ["upload.started", "upload.completed"]

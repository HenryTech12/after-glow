"""A one-off check of the configured object storage (R2 in production, MinIO locally) against
everything the upload pipeline relies on (D-070, D-071): `python -m app.cli storage-check`.

It runs the multipart flow a browser runs, with real SHA-256 part checksums against signed part
URLs, and checks that storage itself refuses a tampered part and a part without its checksum,
that the composite checksum it records is the one the API recomputes, that the worker's ranged
reads work, that unsigned reads are refused (the buckets are private), that the CORS rule
answers the Studio's origin, and that the media bucket takes, lists and deletes encoded output.
Everything it writes is under `checks/` and is deleted at the end, whatever happened.
"""

import base64
import hashlib
import os
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass

import httpx

from app.core.config import Settings
from app.integrations.storage import Storage, StorageError, StoredPart, composite_hex

MiB = 1024 * 1024
TIMEOUT = httpx.Timeout(60.0, connect=10.0)


@dataclass
class Step:
    name: str
    ok: bool
    detail: str
    ms: int


def _b64(data: bytes) -> str:
    return base64.b64encode(hashlib.sha256(data).digest()).decode()


def _refused(http: httpx.Client, url: str, content: bytes, headers: dict[str, str]) -> str | None:
    """None if storage took the request; otherwise how it refused. Some stores close the
    connection before their error reaches a client still sending a large body."""
    try:
        r = http.put(url, content=content, headers=headers)
    except (httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError) as err:
        return f"connection closed ({type(err).__name__})"
    return None if r.status_code < 300 else f"HTTP {r.status_code}"


def run_check(storage: Storage, settings: Settings) -> list[Step]:
    steps: list[Step] = []
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    key = f"checks/{stamp}-{secrets.token_hex(4)}"
    media_prefix = f"{key}/"
    part1, part2 = os.urandom(5 * MiB), os.urandom(1 * MiB)
    upload_id: str | None = None
    completed = False
    exposed: list[str] = []
    origin = (settings.storage_origins or ["http://localhost:3000"])[0]

    def step(name: str, action: Callable[[], str]) -> bool:
        started = time.monotonic()
        try:
            detail, ok = action(), True
        except Exception as err:
            detail, ok = f"{type(err).__name__}: {err}"[:300], False
        steps.append(Step(name, ok, detail, round((time.monotonic() - started) * 1000)))
        return ok

    with httpx.Client(timeout=TIMEOUT) as http:

        def create() -> str:
            nonlocal upload_id
            upload_id = storage.create_multipart(key, "video/mp4")
            return f"upload {upload_id[:16]}… for {storage.uploads_bucket}/{key}"

        def put_good_part() -> str:
            assert upload_id is not None
            url = storage.part_url(key, upload_id, 1, _b64(part1), 600)
            r = http.put(
                url,
                content=part1,
                headers={"x-amz-checksum-sha256": _b64(part1), "Origin": origin},
            )
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
            exposed.extend(
                h.strip().lower()
                for h in r.headers.get("access-control-expose-headers", "").split(",")
            )
            return f"5 MiB part accepted, ETag {r.headers.get('etag', '?')}"

        def tampered_part() -> str:
            assert upload_id is not None
            url = storage.part_url(key, upload_id, 2, _b64(part2), 600)
            tampered = bytes([part2[0] ^ 0xFF]) + part2[1:]
            how = _refused(http, url, tampered, {"x-amz-checksum-sha256": _b64(part2)})
            if how is None:
                raise RuntimeError("storage ACCEPTED a part whose bytes do not match its checksum")
            return f"refused ({how})"

        def unsigned_checksum() -> str:
            assert upload_id is not None
            url = storage.part_url(key, upload_id, 2, _b64(part2), 600)
            how = _refused(http, url, part2, {})
            if how is None:
                raise RuntimeError("storage ACCEPTED a part sent without its signed checksum")
            return f"refused ({how})"

        def last_part() -> str:
            assert upload_id is not None
            url = storage.part_url(key, upload_id, 2, _b64(part2), 600)
            r = http.put(url, content=part2, headers={"x-amz-checksum-sha256": _b64(part2)})
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
            return "1 MiB last part accepted"

        def listed() -> str:
            assert upload_id is not None
            parts = storage.list_parts(key, upload_id)
            got = [(p.number, p.size, p.sha256) for p in parts]
            want = [(1, len(part1), _b64(part1)), (2, len(part2), _b64(part2))]
            if got != want:
                raise RuntimeError(f"parts listed as {got}")
            return "2 parts, each with the SHA-256 storage verified"

        def complete() -> str:
            nonlocal completed
            assert upload_id is not None
            parts: list[StoredPart] = storage.list_parts(key, upload_id)
            recorded = storage.complete_multipart(key, upload_id, parts)
            completed = True
            ours = composite_hex([_b64(part1), _b64(part2)])
            theirs = base64.b64decode(recorded.split("-", 1)[0]).hex() if recorded else ""
            if theirs != ours:
                raise RuntimeError(f"storage recorded {recorded!r}; the API computes {ours}")
            return f"composite {recorded} = sha256(part digests) {ours[:16]}…"

        def head() -> str:
            stored = storage.head(key)
            if stored is None:
                raise RuntimeError("the completed object is missing")
            if stored.size != len(part1) + len(part2):
                raise RuntimeError(f"size {stored.size}")
            ours = composite_hex([_b64(part1), _b64(part2)])
            theirs = base64.b64decode((stored.sha256 or "").split("-", 1)[0]).hex()
            if theirs != ours:
                raise RuntimeError(f"HEAD gives checksum {stored.sha256!r}")
            return f"{stored.size} bytes, {stored.content_type}, checksum kept"

        def ranged_read() -> str:
            url = storage.read_url(key, 120)
            r = http.get(url, headers={"Range": "bytes=5242870-5242889"})
            want = (part1 + part2)[5242870:5242890]
            if r.status_code != 206 or r.content != want:
                raise RuntimeError(f"HTTP {r.status_code}, {len(r.content)} bytes")
            return "206 across the part boundary, bytes match"

        def private() -> str:
            base = settings.storage_public_url.rstrip("/")
            r = http.get(f"{base}/{storage.uploads_bucket}/{key}")
            if r.status_code < 400:
                raise RuntimeError(f"an unsigned GET returned HTTP {r.status_code}: not private")
            return f"unsigned GET refused (HTTP {r.status_code})"

        def cors() -> str:
            assert upload_id is not None or completed
            url = storage.part_url(key, "x", 1, _b64(part2), 60)
            r = http.options(
                url,
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "PUT",
                    "Access-Control-Request-Headers": "x-amz-checksum-sha256",
                },
            )
            allowed = r.headers.get("access-control-allow-origin")
            if allowed not in (origin, "*"):
                raise RuntimeError(
                    f"preflight from {origin}: HTTP {r.status_code}, allow-origin {allowed!r} "
                    "(run python -m app.cli storage-cors)"
                )
            # The browser reads each part's ETag to complete the upload.
            if "etag" not in exposed and "*" not in exposed:
                raise RuntimeError(
                    f"part responses to {origin} do not expose ETag (run python -m app.cli "
                    "storage-cors)"
                )
            return f"{origin} may PUT with the checksum header, and can read ETag"

        def abort() -> str:
            other = storage.create_multipart(f"{key}-aborted", "video/mp4")
            storage.abort_multipart(f"{key}-aborted", other)
            storage.abort_multipart(f"{key}-aborted", other)  # twice: already gone is fine
            return "an unfinished upload is aborted (and aborting again is harmless)"

        def media() -> str:
            size = storage.put_media(
                f"{media_prefix}master.m3u8", b"#EXTM3U\n", "application/vnd.apple.mpegurl", "x"
            )
            storage.put_media(
                f"{media_prefix}seg_00000.m4s", b"\0" * 1024, "video/iso.segment", "x"
            )
            listed = storage.list_media(media_prefix)
            if len(listed) != 2 or storage.get_media(f"{media_prefix}master.m3u8") != b"#EXTM3U\n":
                raise RuntimeError(f"listed {listed}")
            return f"media bucket {storage.media_bucket}: wrote, listed, read back ({size} B)"

        ok = step("create a multipart upload (SHA-256, composite)", create)
        if ok:
            step("part 1 with its signed checksum", put_good_part)
            step("a tampered part is refused by storage", tampered_part)
            step("a part without its checksum header is refused", unsigned_checksum)
            step("part 2 with its signed checksum", last_part)
            step("list the parts with their checksums", listed)
            if step("complete; composite checksum matches the API's", complete):
                step("the object keeps its size and checksum", head)
                step("ranged read through a signed URL (the worker's relay)", ranged_read)
                step("unsigned reads are refused (private bucket)", private)
            step("CORS preflight from the Studio's origin", cors)
        step("abort an unfinished upload", abort)
        step("media bucket: write, list, read", media)

        def cleanup() -> str:
            removed = storage.delete_media_prefix(media_prefix)
            if upload_id and not completed:
                storage.abort_multipart(key, upload_id)
            try:
                storage.delete(key)
            except StorageError as err:
                if err.code not in ("NoSuchKey", "404"):
                    raise
            return f"removed the test object and {removed} media files"

        step("clean up", cleanup)
    return steps


def format_steps(steps: list[Step], settings: Settings) -> str:
    lines = [
        f"Storage check: {settings.s3_endpoint_url} "
        f"(uploads {settings.s3_bucket_uploads}, media {settings.s3_bucket_media})",
        "",
    ]
    width = max(len(s.name) for s in steps)
    for s in steps:
        lines.append(
            f"{'PASS' if s.ok else 'FAIL'}  {s.name.ljust(width)}  {s.ms:>6} ms  {s.detail}"
        )
    passed = sum(s.ok for s in steps)
    lines += ["", f"{passed} of {len(steps)} steps passed."]
    return "\n".join(lines)

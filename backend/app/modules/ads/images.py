"""Ad pictures (D-111), converted in the media sandbox like episode stills (D-104): the
uploaded file is untrusted, so it is probed and re-encoded with no network into two WebP
sizes, cropped to fill the placement's shape, and only those are served:

    ads/{ad}/{hash16}-{1280,640}.webp   pre-roll, 16:9
    ads/{ad}/{hash16}-{1200,600}.webp   banner, 3:1

The media edge serves that one shape without a token (`/a/ads/...`), immutable under hashed
names, like catalogue art.
"""

import asyncio
import hashlib
import logging
import re
import shutil

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.integrations.sandbox import Limits, Sandbox, SandboxError, SandboxTimeout
from app.integrations.storage import Storage, StorageError
from app.modules.ads.models import Ad
from app.modules.ads.service import SIZES, WIDTHS
from app.modules.catalogue.stills import ART_CACHE, StillRejected, check_picture
from app.modules.video_processing.ffmpeg import SOURCE_URL

log = logging.getLogger(__name__)

AD_KEY = re.compile(r"^ads/ad_[0-9a-f]{16}/[0-9a-f]{16}$")
AD_FILES = re.compile(r"^ad-(\d{3,4})\.webp$")
AD_SANDBOX = Limits(seconds=60, memory="512m", cpus="1", file_bytes=4 * 1024 * 1024)
MAX_INPUT = 2 * 1024 * 1024
# Smallest picture we take for each placement: the small size, at least.
MINIMUM = {"preroll": (640, 360), "banner": (600, 200)}


def ad_args(placement: str) -> list[str]:
    width, height = SIZES[placement]
    big, small = WIDTHS[placement]
    small_h = height * small // width
    graph = (
        f"[0:v]scale={width}:{height}:force_original_aspect_ratio=increase,"
        f"crop={width}:{height},setsar=1,split=2[a][b];[b]scale={small}:{small_h}[b2]"
    )
    out: list[str] = []
    for label, w in (("[a]", big), ("[b2]", small)):
        out += ["-map", label, "-frames:v", "1", "-c:v", "libwebp", "-quality", "78"]
        out += [f"/out/ad-{w}.webp"]
    return [
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-v",
        "error",
        "-protocol_whitelist",
        "http,tcp",
        "-i",
        SOURCE_URL,
        "-filter_complex",
        graph,
        *out,
    ]


def _convert(storage: Storage, sandbox: Sandbox, placement: str, ref: str) -> dict[str, bytes]:
    url = storage.read_url(ref, 600)
    check_picture(sandbox.probe(url), MINIMUM[placement])
    scratch = sandbox.scratch("ad")
    try:
        sandbox.ffmpeg(
            url,
            ad_args(placement),
            scratch=scratch,
            limits=AD_SANDBOX,
            max_input_bytes=MAX_INPUT + 1024 * 1024,
            max_output_bytes=3 * 1024 * 1024,
        )
        found: dict[str, bytes] = {}
        for path in scratch.iterdir():
            m = AD_FILES.match(path.name)
            if m and path.is_file() and not path.is_symlink():
                found[m.group(1)] = path.read_bytes()
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    if set(found) != {str(w) for w in WIDTHS[placement]} or not all(found.values()):
        raise StillRejected("The picture could not be converted. Try another one.")
    return found


async def make_ad_image(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    ad_id: str,
    request: str,
) -> str:
    async with sessions() as db:
        ad = await db.get(Ad, ad_id)
        if ad is None or ad.image_request != request or not ad.image_pending:
            return "stale"
        placement, ref = ad.placement, ad.image_pending
    message = ""
    files: dict[str, bytes] = {}
    try:
        files = await asyncio.to_thread(_convert, storage, sandbox, placement, ref)
    except StillRejected as err:
        message = str(err)
    except SandboxTimeout:
        message = "Converting the picture took too long. Try a smaller one."
    except SandboxError as err:
        log.warning("ad image for %s failed in the sandbox: %s", ad_id, err)
        message = "This picture is damaged or not one we can read."
    key = ""
    if not message:
        big = str(WIDTHS[placement][0])
        key = f"ads/{ad_id}/{hashlib.sha256(files[big]).hexdigest()[:16]}"
        assert AD_KEY.match(key)
        for width, data in files.items():
            await asyncio.to_thread(
                storage.put_media, f"{key}-{width}.webp", data, "image/webp", ART_CACHE
            )
    old = None
    async with sessions() as db:
        ad = await db.get(Ad, ad_id, with_for_update=True)
        if ad is None or ad.image_request != request:
            if key:
                await asyncio.to_thread(storage.delete_media_prefix, f"{key}-")
            return "stale"
        if message:
            ad.image_status, ad.image_error = "failed", message[:200]
        else:
            old = ad.image_key
            ad.image_key, ad.image_status, ad.image_error = key, "ready", ""
        ad.image_pending = None
        await db.commit()
    if old and old != key:
        await asyncio.to_thread(storage.delete_media_prefix, f"{old}-")
    try:
        await asyncio.to_thread(storage.delete, ref)
    except StorageError as err:
        log.warning("could not delete the ad upload %s: %s", ref, err)
    return "failed" if message else "ready"

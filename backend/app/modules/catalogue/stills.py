"""Episode stills (P1, D-104): the picture beside each episode on the title page.

A producer (or an editor) picks one of the three poster frames the encoder took from the
episode's own cut, or uploads a still of their own (JPEG, PNG or WebP, up to 10 MB, at least
640x360). Either way the picture is untrusted input: a worker on the `media_check` queue
probes it and converts it in the media sandbox (no network) into three 16:9 WebP sizes, named
by their content hash, under the public art prefix of the media bucket:

    art/{title}/{episode}/{hash16}-{320,640,1280}.webp

The media edge serves that prefix without a token (`/a/art/...`): stills are catalogue art,
public like the synopsis, and immutable under their hashed names. Nothing else is ever
written under `art/`, and the edge serves nothing else without a token.

While a new still is being made the last one stays shown. `still_request` names the newest
request: a slower, older job never overwrites a newer choice.
"""

import asyncio
import base64
import binascii
import hashlib
import logging
import re
import secrets
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request, Response
from fastapi import Path as PathParam
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.integrations import cdn
from app.integrations.sandbox import Limits, Sandbox, SandboxError, SandboxTimeout
from app.integrations.storage import Storage, StorageError
from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Episode, Season, Title
from app.modules.catalogue.still_urls import WIDTHS
from app.modules.catalogue.studio import Makers, TitleId, _title, actor_of, can_edit, still_out
from app.modules.catalogue.studio_schemas import EpisodeStill
from app.modules.uploads.models import MediaAsset
from app.modules.video_processing.ffmpeg import SOURCE_URL

log = logging.getLogger(__name__)

router = APIRouter(prefix=f"{API_PREFIX}/studio", tags=["studio"])

EpisodeId = Annotated[str, PathParam(min_length=1, max_length=96)]

STILL_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
# What ffprobe calls each type's single picture.
PICTURE_CODECS = {"mjpeg", "png", "webp"}
MAX_STILL_BYTES = 10 * 1024 * 1024
MIN_UPLOAD = (640, 360)
MAX_SIDE = 8000
UPLOAD_SECONDS = 15 * 60
FRAME_SECONDS = 10 * 60
STILL_LIMIT = Limit("episode-still", 60, 60 * 60)
ART_CACHE = "public, max-age=31536000, immutable"
ART_KEY = re.compile(r"^art/[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,96}/[0-9a-f]{16}$")
STILL_FILES = re.compile(r"^still-(320|640|1280)\.webp$")
UPLOAD_KEY = re.compile(r"^stills/[A-Za-z0-9_-]{1,96}/[A-Za-z0-9_-]{16,64}$")


class StillFrame(BaseModel):
    index: int
    url: str


class StillFrames(BaseModel):
    items: list[StillFrame]
    expires_at: int


class StillUploadIn(BaseModel):
    content_type: Literal["image/jpeg", "image/png", "image/webp"]
    size: Annotated[int, Field(gt=0)]
    # Base64 SHA-256 of the file: storage refuses bytes that do not match it.
    sha256: Annotated[str, Field(min_length=44, max_length=44)]


class StillUpload(BaseModel):
    key: str
    url: str
    headers: dict[str, str]


class StillIn(BaseModel):
    source: Literal["frame", "upload"]
    frame: Annotated[int, Field(ge=1, le=3)] | None = None
    key: Annotated[str, Field(max_length=200)] | None = None


async def _episode(db: AsyncSession, title: Title, episode_id: str) -> Episode:
    episode = await db.scalar(
        select(Episode)
        .join(Season, Season.id == Episode.season_id)
        .where(Episode.id == episode_id, Season.title_id == title.id)
    )
    if episode is None:
        raise AppError("EPISODE_NOT_FOUND", "That episode was not found.", 404)
    return episode


async def _poster_keys(db: AsyncSession, episode: Episode) -> list[str]:
    if episode.media_asset_id is None:
        return []
    asset = await db.get(MediaAsset, episode.media_asset_id)
    if asset is None:
        return []
    keys = (asset.extras or {}).get("posters") or []
    return [k for k in keys if isinstance(k, str)][:3]


def _storage(request: Request) -> Storage:
    storage: Storage = request.app.state.storage
    return storage


StillEnqueue = Callable[[str, str], None]


def celery_enqueue(episode_id: str, request: str) -> None:
    from app.workers.tasks.stills import make_still

    make_still.apply_async(
        kwargs={"episode_id": episode_id, "request": request}, queue="media_check"
    )


@router.get("/titles/{title_id}/episodes/{episode_id}/frames", response_model=StillFrames)
async def frames(
    title_id: TitleId,
    episode_id: EpisodeId,
    account: Makers,
    db: DbSession,
    settings: AppSettings,
    response: Response,
) -> StillFrames:
    """The poster frames of the episode's own cut, through the media edge with a token that
    lasts ten minutes (they sit in the private media bucket)."""
    response.headers["Cache-Control"] = "private, no-store"
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    episode = await _episode(db, title, episode_id)
    keys = await _poster_keys(db, episode)
    if not keys:
        return StillFrames(items=[], expires_at=0)
    prefix = "/".join(keys[0].split("/")[:3])
    expires = int(datetime.now(UTC).timestamp()) + FRAME_SECONDS
    grant = cdn.grant(
        settings.media_public_url, settings.media_keys, prefix, f"studio-{actor.id}", expires
    )
    return StillFrames(
        items=[
            StillFrame(index=i + 1, url=grant.url(k[len(prefix) + 1 :]))
            for i, k in enumerate(keys)
            if k.startswith(prefix + "/")
        ],
        expires_at=expires,
    )


@router.post("/titles/{title_id}/episodes/{episode_id}/still/upload", response_model=StillUpload)
async def start_upload(
    title_id: TitleId,
    episode_id: EpisodeId,
    body: StillUploadIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> StillUpload:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    can_edit(actor, title)
    await _episode(db, title, episode_id)
    if body.size > MAX_STILL_BYTES:
        raise AppError("STILL_TOO_LARGE", "Use a picture of 10 MB or less.", 422)
    try:
        if len(base64.b64decode(body.sha256, validate=True)) != 32:
            raise ValueError
    except (binascii.Error, ValueError) as err:
        raise AppError("VALIDATION_ERROR", "The file's checksum is not valid.", 422) from err
    await enforce(redis, STILL_LIMIT, str(actor.id), "Too many stills this hour. Try later.")
    key = f"stills/{episode_id}/{secrets.token_urlsafe(18)}"
    url = _storage(request).put_url(key, body.content_type, body.size, body.sha256, UPLOAD_SECONDS)
    return StillUpload(
        key=key,
        url=url,
        headers={"Content-Type": body.content_type, "x-amz-checksum-sha256": body.sha256},
    )


async def request_still(
    db: AsyncSession,
    storage: Storage,
    enqueue: StillEnqueue,
    actor_id: Any,
    title: Title,
    episode: Episode,
    body: StillIn,
) -> EpisodeStill:
    if body.source == "frame":
        keys = await _poster_keys(db, episode)
        if body.frame is None or body.frame > len(keys):
            raise AppError(
                "STILL_NO_FRAME",
                "This episode has no frames yet: upload its video, or a picture instead.",
                422,
            )
        ref = keys[body.frame - 1]
    else:
        if (
            not body.key
            or not UPLOAD_KEY.match(body.key)
            or not body.key.startswith(f"stills/{episode.id}/")
        ):
            raise AppError("VALIDATION_ERROR", "Upload the picture first.", 422)
        stored = await asyncio.to_thread(storage.head, body.key)
        if stored is None:
            raise AppError("STILL_NOT_UPLOADED", "The picture did not arrive. Try again.", 422)
        if stored.size > MAX_STILL_BYTES or stored.content_type not in STILL_TYPES:
            raise AppError("STILL_TOO_LARGE", "Use a JPEG, PNG or WebP of 10 MB or less.", 422)
        ref = body.key
    request = secrets.token_hex(8)
    episode.still_request = request
    episode.still_pending = f"{body.source}:{ref}"
    episode.still_status = "processing"
    episode.still_error = ""
    await record(
        db,
        actor=actor_id,
        action="episode.still_requested",
        target_type="episode",
        target_id=episode.id,
        details={"title_id": title.id, "source": body.source, "frame": body.frame},
    )
    await db.commit()
    await asyncio.to_thread(enqueue, episode.id, request)
    return still_out(episode)


@router.post(
    "/titles/{title_id}/episodes/{episode_id}/still",
    response_model=EpisodeStill,
    status_code=202,
)
async def set_still(
    title_id: TitleId,
    episode_id: EpisodeId,
    body: StillIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> EpisodeStill:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    can_edit(actor, title)
    episode = await _episode(db, title, episode_id)
    await enforce(redis, STILL_LIMIT, str(actor.id), "Too many stills this hour. Try later.")
    enqueue: StillEnqueue = request.app.state.still_enqueue
    return await request_still(db, _storage(request), enqueue, actor.id, title, episode, body)


@router.delete("/titles/{title_id}/episodes/{episode_id}/still", status_code=204)
async def remove_still(
    title_id: TitleId,
    episode_id: EpisodeId,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> Response:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    can_edit(actor, title)
    episode = await _episode(db, title, episode_id)
    old = episode.still_key
    episode.still_key = None
    episode.still_source = None
    episode.still_status = "none"
    episode.still_error = ""
    episode.still_request = None
    episode.still_pending = None
    await record(
        db,
        actor=actor.id,
        action="episode.still_removed",
        target_type="episode",
        target_id=episode.id,
        details={"title_id": title.id},
    )
    await db.commit()
    await invalidate(redis)
    if old:
        await asyncio.to_thread(_storage(request).delete_media_prefix, f"{old}-")
    return Response(status_code=204)


# ---- In the worker ----------------------------------------------------------------------------


class StillRejected(Exception):
    """The picture can't be used; the message says why, for the producer."""


@dataclass(frozen=True)
class Picture:
    width: int
    height: int


def check_picture(probe: dict[str, Any], minimum: tuple[int, int]) -> Picture:
    streams = [s for s in probe.get("streams", []) if s.get("codec_type") == "video"]
    if len(streams) != 1 or streams[0].get("codec_name") not in PICTURE_CODECS:
        raise StillRejected("This is not a JPEG, PNG or WebP picture.")
    stream = streams[0]
    frames = stream.get("nb_frames")
    if frames not in (None, "N/A", "1", 1):
        raise StillRejected("Use a still picture, not an animation.")
    width, height = int(stream.get("width") or 0), int(stream.get("height") or 0)
    if width < minimum[0] or height < minimum[1]:
        raise StillRejected(f"Use a picture of at least {minimum[0]}x{minimum[1]} pixels.")
    if width > MAX_SIDE or height > MAX_SIDE:
        raise StillRejected(f"Use a picture no wider or taller than {MAX_SIDE} pixels.")
    return Picture(width, height)


def still_args() -> list[str]:
    """One picture in, three 16:9 WebP stills out (cropped to fill, not stretched)."""
    graph = (
        "[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1,"
        "split=3[a][b][c];[b]scale=640:360[b2];[c]scale=320:180[c2]"
    )
    out: list[str] = []
    for label, width in (("[a]", 1280), ("[b2]", 640), ("[c2]", 320)):
        out += ["-map", label, "-frames:v", "1", "-c:v", "libwebp", "-quality", "80"]
        out += [f"/out/still-{width}.webp"]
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


STILL_SANDBOX = Limits(seconds=60, memory="512m", cpus="1", file_bytes=4 * 1024 * 1024)


def _convert(storage: Storage, sandbox: Sandbox, source: str, ref: str) -> dict[str, bytes]:
    """Probes and converts the picture in the sandbox; returns the stills by width."""
    url = storage.media_read_url(ref, 600) if source == "frame" else storage.read_url(ref, 600)
    check_picture(sandbox.probe(url), (320, 180) if source == "frame" else MIN_UPLOAD)
    scratch = sandbox.scratch("still")
    try:
        sandbox.ffmpeg(
            url,
            still_args(),
            scratch=scratch,
            limits=STILL_SANDBOX,
            max_input_bytes=MAX_STILL_BYTES + 1024 * 1024,
            max_output_bytes=6 * 1024 * 1024,
        )
        found: dict[str, bytes] = {}
        for path in scratch.iterdir():
            if STILL_FILES.match(path.name) and path.is_file() and not path.is_symlink():
                found[path.name.split("-")[1].split(".")[0]] = path.read_bytes()
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    if set(found) != {str(w) for w in WIDTHS} or not all(found.values()):
        raise StillRejected("The picture could not be converted. Try another one.")
    return found


async def make_still(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    redis: Any,
    episode_id: str,
    request: str,
) -> str:
    """Makes the episode's still for one request; returns the outcome."""
    async with sessions() as db:
        episode = await db.get(Episode, episode_id)
        if episode is None or episode.still_request != request or not episode.still_pending:
            return "stale"
        source, _, ref = episode.still_pending.partition(":")
        title_id = await db.scalar(select(Season.title_id).where(Season.id == episode.season_id))
    message = ""
    files: dict[str, bytes] = {}
    try:
        files = await asyncio.to_thread(_convert, storage, sandbox, source, ref)
    except StillRejected as err:
        message = str(err)
    except SandboxTimeout:
        message = "Converting the picture took too long. Try a smaller one."
    except SandboxError as err:
        log.warning("still for %s failed in the sandbox: %s", episode_id, err)
        message = "This picture is damaged or not one we can read."
    except StorageError as err:
        log.warning("still for %s: storage error %s", episode_id, err)
        raise
    key = ""
    if not message:
        digest = hashlib.sha256(files["1280"]).hexdigest()[:16]
        key = f"art/{title_id}/{episode_id}/{digest}"
        assert ART_KEY.match(key)
        for width, data in files.items():
            await asyncio.to_thread(
                storage.put_media, f"{key}-{width}.webp", data, "image/webp", ART_CACHE
            )
    async with sessions() as db:
        episode = await db.get(Episode, episode_id, with_for_update=True)
        if episode is None or episode.still_request != request:
            # A newer request (or a removal) came first: this one's files are not used.
            if key:
                await asyncio.to_thread(storage.delete_media_prefix, f"{key}-")
            return "stale"
        old = episode.still_key
        if message:
            episode.still_status = "failed"
            episode.still_error = message[:200]
        else:
            episode.still_key = key
            episode.still_source = source
            episode.still_status = "ready"
            episode.still_error = ""
        episode.still_pending = None
        await db.commit()
    if not message:
        await invalidate(redis)
        if old and old != key:
            await asyncio.to_thread(storage.delete_media_prefix, f"{old}-")
    if source == "upload":
        try:
            await asyncio.to_thread(storage.delete, ref)
        except StorageError as err:
            log.warning("could not delete the still upload %s: %s", ref, err)
    return "failed" if message else "ready"

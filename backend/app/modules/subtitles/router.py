"""Studio subtitles (D-073): the tracks of a title's cut, reviewed before viewers see them.

Auto tracks arrive as drafts from speech-to-text at ingest; an editor (or the creator of a
title still in draft or review) corrects the cues and approves them. Creators can upload their
own .srt or .vtt, which is ready at once. A ready track is written to the private media bucket
as WebVTT under a new name for every version (cached forever, never overwritten); playback
(Increment 8) serves ready tracks only. Every change is audit-logged.
"""

import asyncio
import base64
import binascii
import secrets
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Path, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.api import API_PREFIX
from app.core.deps import DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, hit, limited
from app.integrations.storage import Storage, StorageError
from app.modules.audit.service import record
from app.modules.catalogue.models import Title
from app.modules.catalogue.studio import Actor, Makers, Viewers, _title, actor_of, can_edit
from app.modules.catalogue.studio import TitleId as TitleKey
from app.modules.subtitles import cues as cue_rules
from app.modules.subtitles.models import SubtitleTrack
from app.modules.subtitles.schemas import (
    ApproveIn,
    CueOut,
    SaveCuesIn,
    SubtitleTrackDetail,
    SubtitleTrackOut,
    SubtitleTracks,
    UploadSubtitlesIn,
)
from app.modules.subtitles.service import language_name, queue, queued_key
from app.modules.uploads.models import MediaAsset, ProcessingJob
from app.modules.users.models import User
from app.modules.video_processing.queue import MediaEnqueue
from app.modules.video_processing.service import CACHE_IMMUTABLE, media_prefix

router = APIRouter(prefix=f"{API_PREFIX}/studio/titles", tags=["studio subtitles"])

TrackId = Annotated[str, Path(min_length=1, max_length=32)]
WRITE_LIMIT = Limit("subtitle_write", 600, 60 * 60)
VTT_TYPE = "text/vtt; charset=utf-8"


def _now() -> datetime:
    return datetime.now(UTC)


def _invalid(message: str) -> AppError:
    return AppError("VALIDATION_ERROR", message, 422)


def _track_missing() -> AppError:
    return AppError("SUBTITLES_NOT_FOUND", "Those subtitles were not found.", 404)


def _changed() -> AppError:
    return AppError(
        "SUBTITLES_CHANGED",
        "Someone saved these subtitles after you opened them. Reload to see their changes.",
        409,
    )


def _busy() -> AppError:
    return AppError(
        "SUBTITLES_BUSY", "These subtitles are still being transcribed. Try again shortly.", 409
    )


async def _cut(db: AsyncSession, title: Title) -> MediaAsset | None:
    """The cut subtitles are made for: the one the title plays, else the newest encoded."""
    if title.media_asset_id:
        asset = await db.get(MediaAsset, title.media_asset_id)
        if asset is not None:
            return asset
    return (
        await db.scalars(
            select(MediaAsset)
            .where(MediaAsset.title_id == title.id, MediaAsset.status == "ready")
            .order_by(MediaAsset.created_at.desc())
            .limit(1)
        )
    ).first()


async def _names(db: AsyncSession, tracks: list[SubtitleTrack]) -> dict[object, str]:
    ids = {t.reviewed_by for t in tracks if t.reviewed_by}
    if not ids:
        return {}
    rows = await db.execute(select(User.id, User.display_name).where(User.id.in_(ids)))
    return {uid: name for uid, name in rows.all()}


def _view(t: SubtitleTrack, names: dict[object, str]) -> SubtitleTrackOut:
    return SubtitleTrackOut(
        id=t.id,
        origin=t.origin,
        audio_order=t.audio_order,
        language=t.language,
        label=t.label,
        status=t.status,
        progress=t.progress,
        cue_count=t.cue_count,
        version=t.version,
        engine=t.engine,
        language_probability=t.language_probability,
        error=t.error,
        reviewed_by=names.get(t.reviewed_by) if t.reviewed_by else None,
        reviewed_at=t.reviewed_at,
        updated_at=t.updated_at,
    )


def _detail(t: SubtitleTrack, names: dict[object, str]) -> SubtitleTrackDetail:
    return SubtitleTrackDetail(
        **_view(t, names).model_dump(),
        cues=[CueOut(start=c[0], end=c[1], text=c[2]) for c in t.cues or []],
    )


async def _track(
    db: AsyncSession, title: Title, track_id: str, *, lock: bool = False
) -> tuple[SubtitleTrack, MediaAsset]:
    track = await db.get(SubtitleTrack, track_id, with_for_update=lock)
    if track is None or track.title_id != title.id:
        raise _track_missing()
    asset = await db.get(MediaAsset, track.asset_id)
    if asset is None:
        raise _track_missing()
    return track, asset


async def _writer(
    db: AsyncSession, redis: RedisClient, account: Makers, key: str
) -> tuple[Actor, Title]:
    actor = await actor_of(db, account)
    title = await _title(db, actor, key)
    can_edit(actor, title)
    allowed, retry = await hit(redis, WRITE_LIMIT, str(actor.id))
    if not allowed:
        raise limited(retry, "Too many subtitle changes. Try again later.")
    return actor, title


def _storage(request: Request) -> Storage:
    storage: Storage = request.app.state.storage
    return storage


async def _publish(storage: Storage, asset: MediaAsset, track: SubtitleTrack) -> None:
    """Writes this version as WebVTT, under a name of its own (immutable)."""
    made = [cue_rules.Cue(c[0], c[1], c[2]) for c in track.cues or []]
    prefix = asset.media_prefix or media_prefix(asset.title_id, asset.id)
    key = f"{prefix}/subtitles/{track.id}-v{track.version}.vtt"
    body = cue_rules.to_vtt(made).encode()
    try:
        await asyncio.to_thread(storage.put_media, key, body, VTT_TYPE, CACHE_IMMUTABLE)
    except StorageError as err:
        raise AppError(
            "STORAGE_UNAVAILABLE", "Storage is unavailable. Try again shortly.", 503
        ) from err
    track.vtt_key = key


@router.get("/{title_id}/subtitles", response_model=SubtitleTracks)
async def list_tracks(title_id: TitleKey, account: Viewers, db: DbSession) -> SubtitleTracks:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    asset = await _cut(db, title)
    if asset is None:
        return SubtitleTracks(asset_id=None, duration_sec=None, items=[])
    tracks = list(
        (
            await db.scalars(
                select(SubtitleTrack)
                .where(SubtitleTrack.asset_id == asset.id)
                .order_by(
                    SubtitleTrack.origin,
                    SubtitleTrack.audio_order.nulls_last(),
                    SubtitleTrack.language,
                )
            )
        ).all()
    )
    names = await _names(db, tracks)
    return SubtitleTracks(
        asset_id=asset.id,
        duration_sec=asset.duration_sec,
        items=[_view(t, names) for t in tracks],
    )


@router.get("/{title_id}/subtitles/{track_id}", response_model=SubtitleTrackDetail)
async def get_track(
    title_id: TitleKey, track_id: TrackId, account: Viewers, db: DbSession
) -> SubtitleTrackDetail:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    track, _ = await _track(db, title, track_id)
    return _detail(track, await _names(db, [track]))


@router.put("/{title_id}/subtitles/{track_id}", response_model=SubtitleTrackDetail)
async def save_track(
    title_id: TitleKey,
    track_id: TrackId,
    body: SaveCuesIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> SubtitleTrackDetail:
    """Saves edited cues. A draft stays a draft until approved; a ready track is reviewed by
    whoever saves it, so the new version is live at once. A failed or skipped auto track can
    be written by hand: it becomes a draft."""
    actor, title = await _writer(db, redis, account, title_id)
    track, asset = await _track(db, title, track_id, lock=True)
    if track.status in ("queued", "running"):
        raise _busy()
    if body.version != track.version:
        raise _changed()
    try:
        made = cue_rules.checked([c.model_dump() for c in body.cues], asset.duration_sec)
    except cue_rules.CueError as err:
        raise _invalid(str(err)) from err
    if not made and track.status == "ready":
        raise _invalid("Live subtitles need at least one cue: delete them instead.")
    track.cues = [c.as_list() for c in made]
    track.cue_count = len(made)
    track.version += 1
    track.updated_at = _now()
    if track.status in ("failed", "skipped"):
        track.status, track.error = "draft", None
    if track.status == "ready":
        track.reviewed_by, track.reviewed_at = actor.id, _now()
        await _publish(_storage(request), asset, track)
    await record(
        db,
        actor=actor.id,
        action="subtitles.edited",
        target_type="title",
        target_id=title.id,
        details={"track": track.id, "version": track.version, "cues": len(made)},
    )
    await db.commit()
    return _detail(track, await _names(db, [track]))


@router.post("/{title_id}/subtitles/{track_id}/approve", response_model=SubtitleTrackDetail)
async def approve_track(
    title_id: TitleKey,
    track_id: TrackId,
    body: ApproveIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> SubtitleTrackDetail:
    """Marks a draft reviewed: it goes live for viewers."""
    actor, title = await _writer(db, redis, account, title_id)
    track, asset = await _track(db, title, track_id, lock=True)
    if track.status != "draft":
        raise AppError("SUBTITLES_NOT_DRAFT", "Only a draft can be approved.", 409)
    if body.version != track.version:
        raise _changed()
    if not track.cue_count:
        raise _invalid("These subtitles have no cues to approve.")
    track.status = "ready"
    track.reviewed_by, track.reviewed_at = actor.id, _now()
    track.updated_at = _now()
    await _publish(_storage(request), asset, track)
    await record(
        db,
        actor=actor.id,
        action="subtitles.approved",
        target_type="title",
        target_id=title.id,
        details={"track": track.id, "version": track.version, "language": track.language},
    )
    await db.commit()
    return _detail(track, await _names(db, [track]))


@router.post("/{title_id}/subtitles/{track_id}/withdraw", response_model=SubtitleTrackDetail)
async def withdraw_track(
    title_id: TitleKey, track_id: TrackId, account: Makers, db: DbSession, redis: RedisClient
) -> SubtitleTrackDetail:
    """Takes a reviewed auto track off for viewers: it is a draft again."""
    actor, title = await _writer(db, redis, account, title_id)
    track, _ = await _track(db, title, track_id, lock=True)
    if track.origin != "auto" or track.status != "ready":
        raise AppError("SUBTITLES_NOT_READY", "Only reviewed auto subtitles can be withdrawn.", 409)
    track.status = "draft"
    track.version += 1
    track.vtt_key = None
    track.updated_at = _now()
    await record(
        db,
        actor=actor.id,
        action="subtitles.withdrawn",
        target_type="title",
        target_id=title.id,
        details={"track": track.id},
    )
    await db.commit()
    return _detail(track, await _names(db, [track]))


@router.post("/{title_id}/subtitles/{track_id}/retry", response_model=SubtitleTrackDetail)
async def retry_track(
    title_id: TitleKey,
    track_id: TrackId,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> SubtitleTrackDetail:
    """Transcribes a failed auto track again."""
    actor, title = await _writer(db, redis, account, title_id)
    track, asset = await _track(db, title, track_id, lock=True)
    if track.origin != "auto" or track.status != "failed":
        raise AppError("SUBTITLES_NOT_FAILED", "Only failed auto subtitles can be retried.", 409)
    job = (
        await db.scalars(
            select(ProcessingJob.id).where(ProcessingJob.asset_id == asset.id).limit(1)
        )
    ).first()
    if job is None:
        raise _track_missing()
    track.status, track.progress, track.error = "queued", 0, None
    track.updated_at = _now()
    await record(
        db,
        actor=actor.id,
        action="subtitles.retried",
        target_type="title",
        target_id=title.id,
        details={"track": track.id},
    )
    await db.commit()
    enqueue: MediaEnqueue = request.app.state.media_enqueue
    await redis.delete(queued_key(track.id))
    await queue(redis, enqueue, job, track.id)
    return _detail(track, await _names(db, [track]))


@router.post("/{title_id}/subtitles", response_model=SubtitleTrackDetail, status_code=201)
async def upload_track(
    title_id: TitleKey,
    body: UploadSubtitlesIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> SubtitleTrackDetail:
    """Adds the creator's own subtitles for one language (replacing an earlier upload of the
    same language). They are ready at once: the person uploading them vouches for them."""
    actor, title = await _writer(db, redis, account, title_id)
    asset = await _cut(db, title)
    if asset is None:
        raise AppError(
            "SUBTITLES_NO_VIDEO", "Upload the film first: subtitles are timed to its video.", 409
        )
    try:
        raw = base64.b64decode(body.data, validate=True)
    except (binascii.Error, ValueError) as err:
        raise _invalid("The file did not arrive whole: try again.") from err
    try:
        made = cue_rules.parse(cue_rules.decode(raw), body.format, asset.duration_sec)
    except cue_rules.CueError as err:
        raise _invalid(str(err)) from err
    track = (
        await db.scalars(
            select(SubtitleTrack)
            .where(
                SubtitleTrack.asset_id == asset.id,
                SubtitleTrack.origin == "upload",
                SubtitleTrack.language == body.language,
            )
            .with_for_update()
        )
    ).first()
    if track is None:
        track = SubtitleTrack(
            id=f"sub_{secrets.token_hex(8)}",
            title_id=title.id,
            asset_id=asset.id,
            origin="upload",
            audio_order=None,
            language=body.language,
            status="ready",
            progress=1.0,
            attempts=0,
            version=0,
            created_by=actor.id,
        )
        db.add(track)
    track.label = body.label or language_name(body.language.split("-")[0])
    track.cues = [c.as_list() for c in made]
    track.cue_count = len(made)
    track.version += 1
    track.status, track.error = "ready", None
    track.reviewed_by, track.reviewed_at = actor.id, _now()
    track.updated_at = _now()
    await _publish(_storage(request), asset, track)
    await record(
        db,
        actor=actor.id,
        action="subtitles.uploaded",
        target_type="title",
        target_id=title.id,
        details={"track": track.id, "language": track.language, "cues": len(made)},
    )
    await db.commit()
    return _detail(track, await _names(db, [track]))


@router.delete("/{title_id}/subtitles/{track_id}", status_code=204)
async def delete_track(
    title_id: TitleKey,
    track_id: TrackId,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> Response:
    """Deletes uploaded subtitles and their files. Auto tracks stay (withdraw them instead)."""
    actor, title = await _writer(db, redis, account, title_id)
    track, asset = await _track(db, title, track_id, lock=True)
    if track.origin != "upload":
        raise AppError(
            "SUBTITLES_AUTO",
            "Auto subtitles stay with the film: withdraw them to keep them off.",
            409,
        )
    prefix = asset.media_prefix or media_prefix(asset.title_id, asset.id)
    try:
        await asyncio.to_thread(
            _storage(request).delete_media_prefix, f"{prefix}/subtitles/{track.id}-"
        )
    except StorageError as err:
        raise AppError(
            "STORAGE_UNAVAILABLE", "Storage is unavailable. Try again shortly.", 503
        ) from err
    await db.delete(track)
    await record(
        db,
        actor=actor.id,
        action="subtitles.deleted",
        target_type="title",
        target_id=title.id,
        details={"track": track.id, "language": track.language},
    )
    await db.commit()
    return Response(status_code=204)

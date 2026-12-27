"""Studio direct upload (spec 8.16, rule 7, D-070).

The browser uploads a video straight to the private uploads bucket as an S3 multipart upload:
this API only authorizes and signs. For each part the browser sends its SHA-256 and gets a URL
signed for exactly that checksum; storage refuses bytes that do not match it. On completion the
whole file's checksum (SHA-256 of the part SHA-256s) is recomputed from what storage verified,
so nothing is read back. The file is then checked in the media sandbox (a Celery task), and the
job waits for the encoder (Increment 7).

Who may upload: editors (and admins) to any title; creators to their own titles while draft or
in review, within their storage quota. Every upload carries a rights declaration linked to the
title's licence record. Starting, completing, cancelling and retrying are audit-logged.
"""

import asyncio
import base64
import math
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Header, Path, Request, Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, hit, limited
from app.core.retry import retry_conflicts
from app.integrations.storage import (
    Storage,
    StorageError,
    StoredPart,
    composite_hex,
    part_checksum,
)
from app.modules.audit.service import record
from app.modules.catalogue.models import Episode, Licence, Season, Title
from app.modules.catalogue.studio import Actor, Makers, Viewers, _title, actor_of, can_edit
from app.modules.subtitles.models import SubtitleTrack
from app.modules.uploads.checks import VIDEO_TYPES
from app.modules.uploads.models import RIGHTS_BASES, MediaAsset, ProcessingJob, UploadSession
from app.modules.uploads.schemas import (
    CompleteIn,
    JobEpisode,
    JobFile,
    JobSubtitles,
    LadderRung,
    PartsIn,
    PartUrl,
    PartUrls,
    ProcessingJobOut,
    ProcessingJobs,
    RenditionOut,
    UploadCreate,
    UploadPartState,
    UploadSessionOut,
)
from app.modules.video_processing.models import Rendition
from app.modules.video_processing.plan import ladder
from app.modules.video_processing.queue import MediaEnqueue

router = APIRouter(prefix=f"{API_PREFIX}/studio", tags=["studio uploads"])

UploadId = Annotated[str, Path(min_length=1, max_length=40)]
JOB_LIST_LIMIT = 100
START_LIMIT = Limit("upload_start", 30, 60 * 60)
# A 50 GB file is 6,400 parts of 8 MB, each asked for once (more on retries): enough for
# about 100 GB an hour, so a fast connection is never held back.
PARTS_LIMIT = Limit("upload_parts", 12_000, 60 * 60)


def _storage(request: Request) -> Storage:
    storage: Storage = request.app.state.storage
    return storage


def invalid(code: str, message: str) -> AppError:
    return AppError(code, message, 422)


def upload_not_found() -> AppError:
    return AppError("UPLOAD_NOT_FOUND", "That upload was not found.", 404)


def gib(size: int) -> str:
    return f"{size / 1024**3:.1f} GB"


def _now() -> datetime:
    return datetime.now(UTC)


# ---- Views ------------------------------------------------------------------------------


def session_view(u: UploadSession, done: dict[int, StoredPart]) -> UploadSessionOut:
    def state(n: int) -> UploadPartState:
        p = done.get(n)
        if p is None:
            return UploadPartState(number=n, done=u.status == "completed")
        return UploadPartState(
            number=n, done=True, etag=p.etag, sha256=base64.b64decode(p.sha256).hex()
        )

    return UploadSessionOut(
        id=u.id,
        title_id=u.title_id,
        episode_id=u.episode_id,
        part_size=u.part_size,
        parts=[state(n) for n in range(1, u.part_count + 1)],
        completed=u.status == "completed",
        job_id=u.job_id,
        expires_at=u.expires_at,
    )


def rendition_view(r: Rendition) -> RenditionOut:
    return RenditionOut(
        name=r.name,
        stage=r.stage,
        kind=r.kind,
        codec=r.codec,
        status=r.status,
        progress=r.progress,
        width=r.width,
        height=r.height,
        language=r.language,
        label=r.label,
        bytes=r.bytes,
        avg_kbps=r.avg_kbps,
        peak_kbps=r.peak_kbps,
        encode_seconds=r.encode_seconds,
        error=r.error,
    )


async def renditions_of(db: AsyncSession, job_ids: list[str]) -> dict[str, list[Rendition]]:
    out: dict[str, list[Rendition]] = {j: [] for j in job_ids}
    if not job_ids:
        return out
    rows = await db.scalars(
        select(Rendition)
        .where(Rendition.job_id.in_(job_ids))
        .order_by(Rendition.job_id, Rendition.position)
    )
    for r in rows:
        out[r.job_id].append(r)
    return out


async def subtitles_of(db: AsyncSession, asset_ids: list[str]) -> dict[str, list[SubtitleTrack]]:
    out: dict[str, list[SubtitleTrack]] = {a: [] for a in asset_ids}
    if not asset_ids:
        return out
    rows = await db.scalars(
        select(SubtitleTrack)
        .where(SubtitleTrack.asset_id.in_(asset_ids), SubtitleTrack.origin == "auto")
        .order_by(SubtitleTrack.asset_id, SubtitleTrack.audio_order)
    )
    for t in rows:
        out[t.asset_id].append(t)
    return out


async def episodes_of(db: AsyncSession, assets: list[MediaAsset]) -> dict[str, JobEpisode]:
    ids = {a.episode_id for a in assets if a.episode_id}
    if not ids:
        return {}
    rows = await db.execute(
        select(Episode.id, Season.number, Episode.number, Episode.title)
        .join(Season, Season.id == Episode.season_id)
        .where(Episode.id.in_(ids))
    )
    return {
        eid: JobEpisode(id=eid, season=season, number=number, title=name)
        for eid, season, number, name in rows
    }


def job_view(
    job: ProcessingJob,
    asset: MediaAsset,
    renditions: list[Rendition] | None = None,
    subtitles: list[SubtitleTrack] | None = None,
    episodes: dict[str, JobEpisode] | None = None,
) -> ProcessingJobOut:
    return ProcessingJobOut(
        id=job.id,
        title_id=job.title_id,
        episode=(episodes or {}).get(asset.episode_id or ""),
        file=JobFile(
            name=asset.filename,
            size=asset.size,
            type=asset.content_type,
            duration_sec=asset.duration_sec,
            width=asset.width,
            height=asset.height,
            sha256=asset.sha256,
        ),
        stage=job.stage,
        progress=job.progress,
        ladder=[LadderRung.model_validate(r) for r in job.ladder],
        renditions=[rendition_view(r) for r in renditions or []],
        published=asset.published_at is not None,
        subtitles=[
            JobSubtitles(
                id=t.id,
                language=t.language,
                label=t.label,
                status=t.status,
                progress=t.progress,
                error=t.error,
            )
            for t in subtitles or []
        ],
        error=job.error,
        created_at=job.created_at,
    )


async def _done_parts(storage: Storage, u: UploadSession) -> dict[int, StoredPart]:
    if u.status != "open":
        return {}
    try:
        parts = await asyncio.to_thread(storage.list_parts, u.storage_key, u.storage_upload_id)
    except StorageError as err:
        if err.code == "NoSuchUpload":
            return {}
        raise _unavailable() from err
    return {p.number: p for p in parts if p.sha256}


def _unavailable() -> AppError:
    return AppError("STORAGE_UNAVAILABLE", "Storage is not answering. Try again shortly.", 503)


async def _own_upload(db: AsyncSession, actor: Actor, upload_id: str) -> UploadSession:
    u = await db.get(UploadSession, upload_id)
    if u is None or u.user_id != actor.id:
        raise upload_not_found()
    return u


def _expired(u: UploadSession) -> bool:
    return u.status == "open" and u.expires_at <= _now()


# ---- Quota ------------------------------------------------------------------------------


async def quota_used(db: AsyncSession, user_id: uuid.UUID, but: str | None = None) -> int:
    """Bytes a creator's uploads hold: stored sources (not rejected ones) and open uploads at
    their declared size."""
    stored = await db.scalar(
        select(func.coalesce(func.sum(MediaAsset.size), 0)).where(
            MediaAsset.uploaded_by == user_id, MediaAsset.status != "rejected"
        )
    )
    pending = select(func.coalesce(func.sum(UploadSession.size), 0)).where(
        UploadSession.user_id == user_id,
        UploadSession.status == "open",
        UploadSession.expires_at > _now(),
    )
    if but is not None:
        pending = pending.where(UploadSession.id != but)
    return int(stored or 0) + int(await db.scalar(pending) or 0)


def _quota_applies(actor: Actor) -> bool:
    return not actor.editor


# ---- Starting and resuming --------------------------------------------------------------


def _validate(body: UploadCreate, settings: Settings) -> None:
    if body.type not in VIDEO_TYPES:
        raise invalid("UPLOAD_TYPE", "Upload an MP4, MOV, MKV or WebM video.")
    if body.size <= 0 or body.size > settings.upload_max_bytes:
        raise invalid("UPLOAD_SIZE", f"Videos can be up to {gib(settings.upload_max_bytes)}.")
    if not (
        math.isfinite(body.duration_sec)
        and body.duration_sec > 0
        and 0 < body.width <= 16384
        and 0 < body.height <= 16384
    ):
        raise invalid("UPLOAD_PROBE", "That file did not open as a video.")
    if body.rights_basis not in RIGHTS_BASES or not body.rights_confirmed:
        raise invalid(
            "UPLOAD_RIGHTS",
            "Confirm that you own this film or hold a licence for it before uploading.",
        )


def _licence_snapshot(licence: Licence) -> dict[str, Any]:
    return {
        "licence_type": licence.licence_type,
        "source": licence.source,
        "proof_url": licence.proof_url,
        "owner": licence.owner,
        "starts_at": licence.starts_at.isoformat(),
        "ends_at": licence.ends_at.isoformat(),
    }


async def _check_episode(db: AsyncSession, title: Title, episode_id: str | None) -> None:
    """A series' videos are its episodes' cuts; a film has one cut of its own (D-079)."""
    if title.kind != "series":
        if episode_id is not None:
            raise invalid("UPLOAD_EPISODE", "This title has no episodes.")
        return
    if episode_id is None:
        raise invalid("UPLOAD_EPISODE", "Choose the episode this video is for.")
    found = await db.scalar(
        select(Episode.id)
        .join(Season, Season.id == Episode.season_id)
        .where(Episode.id == episode_id, Season.title_id == title.id)
    )
    if found is None:
        raise invalid("UPLOAD_EPISODE", "That episode is not part of this title.")


@router.post("/uploads", response_model=UploadSessionOut, status_code=201)
async def start_upload(
    body: UploadCreate,
    request: Request,
    response: Response,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> UploadSessionOut:
    actor = await actor_of(db, account)
    title = await _title(db, actor, body.title_id)
    can_edit(actor, title)
    _validate(body, settings)
    await _check_episode(db, title, body.episode_id)
    storage = _storage(request)
    name = body.filename.strip()[:200] or "video"

    # The same file for the same title resumes its open upload.
    existing = (
        await db.scalars(
            select(UploadSession).where(
                UploadSession.title_id == title.id,
                UploadSession.episode_id.is_(None)
                if body.episode_id is None
                else UploadSession.episode_id == body.episode_id,
                UploadSession.user_id == actor.id,
                UploadSession.status == "open",
                UploadSession.filename == name,
                UploadSession.size == body.size,
                UploadSession.expires_at > _now(),
            )
        )
    ).first()
    if existing is not None:
        response.status_code = 200
        return session_view(existing, await _done_parts(storage, existing))

    allowed, retry = await hit(redis, START_LIMIT, str(actor.id))
    if not allowed:
        raise limited(retry, "Too many uploads started. Try again later.")
    if _quota_applies(actor):
        used = await quota_used(db, actor.id)
        if used + body.size > settings.upload_quota_bytes:
            left = max(0, settings.upload_quota_bytes - used)
            raise invalid(
                "UPLOAD_QUOTA",
                f"This video needs {gib(body.size)}; you have {gib(left)} of "
                f"{gib(settings.upload_quota_bytes)} storage left.",
            )
    licence = await db.get(Licence, title.id)
    if licence is None:
        raise invalid("UPLOAD_RIGHTS", "This title has no licence record yet.")

    upload_id = f"upl_{secrets.token_hex(8)}"
    key = f"sources/{title.id}/{upload_id}"
    try:
        storage_upload_id = await asyncio.to_thread(storage.create_multipart, key, body.type)
    except StorageError as err:
        raise _unavailable() from err
    at = _now()
    u = UploadSession(
        id=upload_id,
        title_id=title.id,
        episode_id=body.episode_id,
        user_id=actor.id,
        status="open",
        filename=name,
        size=body.size,
        content_type=body.type,
        duration_sec=body.duration_sec,
        width=body.width,
        height=body.height,
        part_size=settings.upload_part_size,
        part_count=max(1, math.ceil(body.size / settings.upload_part_size)),
        storage_key=key,
        storage_upload_id=storage_upload_id,
        rights_basis=body.rights_basis,
        rights_confirmed_at=at,
        licence_title_id=licence.title_id,
        licence_snapshot=_licence_snapshot(licence),
        expires_at=at + timedelta(days=settings.upload_session_days),
    )
    db.add(u)
    await record(
        db,
        actor=actor.id,
        action="upload.started",
        target_type="title",
        target_id=title.id,
        details={
            "upload": upload_id,
            "file": name,
            "size": body.size,
            "rights": body.rights_basis,
            "episode": body.episode_id,
        },
    )
    await db.commit()
    return session_view(u, {})


@router.get("/uploads/{upload_id}", response_model=UploadSessionOut)
async def get_upload(
    upload_id: UploadId, request: Request, account: Makers, db: DbSession
) -> UploadSessionOut:
    actor = await actor_of(db, account)
    u = await _own_upload(db, actor, upload_id)
    return session_view(u, await _done_parts(_storage(request), u))


@router.post("/uploads/{upload_id}/parts", response_model=PartUrls)
async def part_urls(
    upload_id: UploadId,
    body: PartsIn,
    request: Request,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> PartUrls:
    actor = await actor_of(db, account)
    u = await _own_upload(db, actor, upload_id)
    if u.status != "open" or _expired(u):
        raise AppError("UPLOAD_CLOSED", "This upload has ended. Start it again.", 409)
    allowed, retry = await hit(redis, PARTS_LIMIT, str(actor.id))
    if not allowed:
        raise limited(retry)
    if any(p.number > u.part_count for p in body.parts):
        raise invalid("VALIDATION_ERROR", f"This upload has {u.part_count} parts.")
    storage = _storage(request)
    seconds = settings.upload_part_url_seconds
    urls = [
        PartUrl(
            number=p.number,
            url=storage.part_url(
                u.storage_key, u.storage_upload_id, p.number, part_checksum(p.sha256), seconds
            ),
        )
        for p in body.parts
    ]
    return PartUrls(parts=urls, expires_at=_now() + timedelta(seconds=seconds))


@router.delete("/uploads/{upload_id}", status_code=204)
async def cancel_upload(
    upload_id: UploadId, request: Request, account: Makers, db: DbSession
) -> Response:
    actor = await actor_of(db, account)
    u = await _own_upload(db, actor, upload_id)
    if u.status != "open":
        raise AppError("UPLOAD_CLOSED", "This upload has already ended.", 409)
    try:
        await asyncio.to_thread(
            _storage(request).abort_multipart, u.storage_key, u.storage_upload_id
        )
    except StorageError as err:
        raise _unavailable() from err
    u.status = "aborted"
    await record(
        db,
        actor=actor.id,
        action="upload.cancelled",
        target_type="title",
        target_id=u.title_id,
        details={"upload": u.id},
    )
    await db.commit()
    return Response(status_code=204)


# ---- Completing -------------------------------------------------------------------------


def _check_parts(
    u: UploadSession, stored: dict[int, StoredPart], body: CompleteIn
) -> list[StoredPart]:
    sent = {p.number: p.etag.strip('"') for p in body.parts}
    parts: list[StoredPart] = []
    for n in range(1, u.part_count + 1):
        p = stored.get(n)
        last = n == u.part_count
        expected = u.size - (u.part_count - 1) * u.part_size if last else u.part_size
        if p is None or sent.get(n) != p.etag:
            raise invalid("UPLOAD_INCOMPLETE", f"Part {n} is missing or does not match.")
        if p.size != expected:
            raise invalid("UPLOAD_INCOMPLETE", f"Part {n} should be {expected} bytes.")
        parts.append(p)
    return parts


@router.post("/uploads/{upload_id}/complete", response_model=ProcessingJobOut)
async def complete_upload(
    upload_id: UploadId,
    body: CompleteIn,
    request: Request,
    account: Makers,
    db: DbSession,
    idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
) -> ProcessingJobOut:
    if not idempotency_key:
        raise AppError("IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.", 400)
    actor = await actor_of(db, account)
    # One completion at a time per upload.
    u = (
        await db.scalars(
            select(UploadSession).where(UploadSession.id == upload_id).with_for_update()
        )
    ).first()
    if u is None or u.user_id != actor.id:
        raise upload_not_found()
    if u.status == "completed":
        if u.idempotency_key == idempotency_key and u.job_id:
            job = await db.get(ProcessingJob, u.job_id)
            if job is not None:
                asset = await db.get(MediaAsset, job.asset_id)
                if asset is not None:
                    return job_view(job, asset, episodes=await episodes_of(db, [asset]))
        raise AppError("UPLOAD_COMPLETED", "This upload is already complete.", 409)
    if u.status != "open" or _expired(u):
        raise AppError("UPLOAD_CLOSED", "This upload has ended. Start it again.", 409)
    title = await db.get(Title, u.title_id)
    if title is None:
        raise upload_not_found()
    can_edit(actor, title)

    storage = _storage(request)
    parts = _check_parts(u, await _done_parts(storage, u), body)
    # The whole file's checksum, from the part checksums storage verified on receipt.
    sha256 = composite_hex([p.sha256 for p in parts])
    if sha256 != body.sha256:
        raise invalid("UPLOAD_CHECKSUM", "The file’s checksum does not match what was uploaded.")
    try:
        stored_checksum = await asyncio.to_thread(
            storage.complete_multipart, u.storage_key, u.storage_upload_id, parts
        )
        head = await asyncio.to_thread(storage.head, u.storage_key)
    except StorageError as err:
        raise _unavailable() from err
    if head is None or head.size != u.size:
        raise invalid("UPLOAD_INCOMPLETE", "The stored file is not the size that was declared.")
    if stored_checksum and not stored_checksum.startswith(f"{_b64(sha256)}-"):
        raise invalid("UPLOAD_CHECKSUM", "Storage’s checksum does not match the file’s.")

    asset = MediaAsset(
        id=f"ast_{secrets.token_hex(8)}",
        title_id=u.title_id,
        episode_id=u.episode_id,
        upload_id=u.id,
        uploaded_by=actor.id,
        bucket=storage.uploads_bucket,
        storage_key=u.storage_key,
        filename=u.filename,
        size=u.size,
        content_type=u.content_type,
        sha256=sha256,
        status="checking",
        duration_sec=u.duration_sec,
        width=u.width,
        height=u.height,
        rights_basis=u.rights_basis,
        licence_title_id=u.licence_title_id,
    )
    job = ProcessingJob(
        id=f"job_{secrets.token_hex(8)}",
        title_id=u.title_id,
        asset_id=asset.id,
        stage="probe",
        progress=0,
        ladder=ladder(u.width, u.height),
        attempts=0,
    )
    db.add(asset)
    await db.flush()
    db.add(job)
    u.status = "completed"
    u.idempotency_key = idempotency_key
    u.job_id = job.id
    u.completed_at = _now()
    await record(
        db,
        actor=actor.id,
        action="upload.completed",
        target_type="title",
        target_id=u.title_id,
        details={"upload": u.id, "job": job.id, "sha256": sha256, "size": u.size},
    )
    await db.commit()
    await db.refresh(job)
    enqueue: MediaEnqueue = request.app.state.media_enqueue
    enqueue(job.id, "probe")
    return job_view(job, asset, episodes=await episodes_of(db, [asset]))


def _b64(hex_digest: str) -> str:
    return part_checksum(hex_digest)


# ---- Jobs -------------------------------------------------------------------------------


@router.get("/jobs", response_model=ProcessingJobs)
async def list_jobs(account: Viewers, db: DbSession) -> ProcessingJobs:
    actor = await actor_of(db, account)
    query = (
        select(ProcessingJob, MediaAsset)
        .join(MediaAsset, MediaAsset.id == ProcessingJob.asset_id)
        .order_by(ProcessingJob.created_at.desc())
        .limit(JOB_LIST_LIMIT)
    )
    if not actor.staff:
        query = query.join(Title, Title.id == ProcessingJob.title_id).where(
            Title.submitted_by == actor.id
        )
    rows = (await db.execute(query)).all()
    by_job = await renditions_of(db, [job.id for job, _ in rows])
    by_asset = await subtitles_of(db, [asset.id for _, asset in rows])
    episodes = await episodes_of(db, [asset for _, asset in rows])
    return ProcessingJobs(
        items=[
            job_view(job, asset, by_job[job.id], by_asset[asset.id], episodes)
            for job, asset in rows
        ]
    )


@router.post("/jobs/{job_id}/retry", response_model=ProcessingJobOut)
async def retry_job(
    job_id: UploadId, request: Request, account: Makers, db: DbSession
) -> ProcessingJobOut:
    async def reset() -> tuple[ProcessingJob, MediaAsset]:
        actor = await actor_of(db, account)
        # The job's row first, as the encoder takes it (D-072): no deadlock with a rendition that
        # is finishing, and two retries at once cannot both pass.
        job = await db.get(ProcessingJob, job_id, with_for_update=True)
        if job is None:
            raise AppError("JOB_NOT_FOUND", "That job was not found.", 404)
        title = await _title(db, actor, job.title_id)
        can_edit(actor, title)
        asset = await db.get(MediaAsset, job.asset_id)
        if asset is None:
            raise AppError("JOB_NOT_FOUND", "That job was not found.", 404)
        if job.stage != "failed":
            raise AppError("JOB_NOT_FAILED", "Only a failed job can be retried.", 409)
        if asset.status == "rejected":
            raise AppError(
                "JOB_NOT_RETRYABLE",
                "This file was rejected. Upload a corrected video instead.",
                409,
            )
        job.stage = job.failed_stage or "probe"
        job.failed_stage = None
        job.error = None
        if job.stage == "probe":
            job.progress = 0
        # Only what failed is made again: finished renditions stay as they are (D-071).
        await db.execute(
            update(Rendition)
            .where(Rendition.job_id == job.id, Rendition.status == "failed")
            .values(status="pending", error=None, progress=0)
        )
        job.updated_at = _now()
        await record(
            db,
            actor=actor.id,
            action="job.retried",
            target_type="title",
            target_id=job.title_id,
            details={"job": job.id},
        )
        await db.commit()
        await db.refresh(job)
        return job, asset

    # A lock conflict with a finishing rendition rolls the request's transaction back: start
    # it again from a clean session.
    job, asset = await retry_conflicts(reset, f"retrying {job_id}", before_retry=db.rollback)
    enqueue: MediaEnqueue = request.app.state.media_enqueue
    enqueue(job.id, job.stage)
    by_job = await renditions_of(db, [job.id])
    by_asset = await subtitles_of(db, [asset.id])
    return job_view(job, asset, by_job[job.id], by_asset[asset.id], await episodes_of(db, [asset]))

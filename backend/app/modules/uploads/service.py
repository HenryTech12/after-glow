"""Work done in Celery workers for uploads (D-070): checking a completed upload in the media
sandbox, and ending uploads left unfinished."""

import asyncio
import logging
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.integrations.sandbox import Sandbox, SandboxError, SandboxTimeout
from app.integrations.storage import Storage, StorageError
from app.modules.audit.service import record
from app.modules.uploads.checks import Rejected, check
from app.modules.uploads.models import MediaAsset, ProcessingJob, UploadSession
from app.modules.video_processing.plan import ladder, source_from
from app.modules.video_processing.queue import MediaEnqueue

log = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(UTC)


def _fail(job: ProcessingJob, message: str) -> None:
    job.failed_stage = job.stage if job.stage != "failed" else (job.failed_stage or "probe")
    job.stage = "failed"
    job.error = message
    job.progress = 0
    job.updated_at = _now()


async def check_upload(
    sessions: async_sessionmaker[AsyncSession],
    storage: Storage,
    sandbox: Sandbox,
    settings: Settings,
    job_id: str,
    enqueue: MediaEnqueue | None = None,
) -> str:
    """Probes the job's file in the sandbox and, when it passes, queues the encoder (D-071).
    Returns the job's stage afterwards."""
    async with sessions() as db:
        job = await db.get(ProcessingJob, job_id, with_for_update=True)
        if job is None or job.stage != "probe":
            return job.stage if job else "missing"
        asset = await db.get(MediaAsset, job.asset_id)
        if asset is None:
            return "missing"
        job.attempts += 1
        job.updated_at = _now()
        await db.commit()
        key, declared = asset.storage_key, asset.content_type

    url = storage.read_url(key, settings.sandbox_probe_seconds + 60)
    outcome: str
    try:
        probe = await asyncio.to_thread(sandbox.probe, url)
        checked = check(declared, probe)
    except Rejected as err:
        outcome, message, checked_or_none = "rejected", str(err), None
    except SandboxTimeout:
        outcome, message, checked_or_none = (
            "rejected",
            "Checking the file took too long. Upload it again, saved by another app.",
            None,
        )
    except SandboxError as err:
        message = str(err)
        if "Invalid data" in message or "could not find" in message.lower():
            outcome, message, checked_or_none = (
                "rejected",
                "This file is damaged or not a video we can read.",
                None,
            )
        else:
            log.warning("media check failed for %s: %s", job_id, message)
            outcome, message, checked_or_none = (
                "error",
                "Checking the file failed on our side. Retry in a moment.",
                None,
            )
    else:
        outcome, message, checked_or_none = "ok", "", checked

    async with sessions() as db:
        job = await db.get(ProcessingJob, job_id, with_for_update=True)
        asset = await db.get(MediaAsset, asset.id)
        if job is None or asset is None:
            return "missing"
        if checked_or_none is not None:
            asset.status = "ready"
            asset.duration_sec = checked_or_none.duration_sec
            asset.width = checked_or_none.width
            asset.height = checked_or_none.height
            asset.probe = checked_or_none.summary
            source = source_from(checked_or_none.summary, checked_or_none.duration_sec)
            job.ladder = ladder(source.width, source.height)
            job.stage = "waiting"
            job.progress = 0
            job.error = None
            job.updated_at = _now()
        elif outcome == "rejected":
            asset.status = "rejected"
            _fail(job, message)
        else:
            _fail(job, message)
        await record(
            db,
            actor=None,
            action=f"upload.check_{outcome}",
            target_type="title",
            target_id=job.title_id,
            details={"job": job.id, "message": message} if message else {"job": job.id},
        )
        await db.commit()
        stage = job.stage
    if stage == "waiting" and enqueue is not None:
        enqueue(job_id, "h264")
    return stage


async def expire_uploads(sessions: async_sessionmaker[AsyncSession], storage: Storage) -> int:
    """Aborts uploads still open past their end (their parts are deleted from storage)."""
    ended = 0
    async with sessions() as db:
        stale = (
            await db.scalars(
                select(UploadSession)
                .where(UploadSession.status == "open", UploadSession.expires_at <= _now())
                .limit(500)
            )
        ).all()
        for u in stale:
            try:
                await asyncio.to_thread(storage.abort_multipart, u.storage_key, u.storage_upload_id)
            except StorageError as err:
                log.warning("could not abort upload %s: %s", u.id, err)
                continue
            u.status = "expired"
            ended += 1
        await db.commit()
    return ended

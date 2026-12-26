"""`python -m app.cli sample-cut <slug> <video>`: gives a seeded title a real encoded cut, for
previews and the live-build Lighthouse gate (D-077). Refused in staging and production.

The file goes to the uploads bucket as an operator upload, then through the same workers as
any Studio upload (probe in the sandbox, H.264 ladder, publish); the command waits until the
title can play. Nothing here is reachable from the API.
"""

import asyncio
import hashlib
import mimetypes
import secrets
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.storage import Storage, composite_hex
from app.modules.audit.service import record
from app.modules.catalogue.models import Licence, Title
from app.modules.uploads.checks import VIDEO_TYPES
from app.modules.uploads.models import MediaAsset, ProcessingJob, UploadSession
from app.modules.video_processing.queue import MediaEnqueue, celery_enqueue


class SampleRefused(Exception):
    """The command cannot run here, or the title or file is not usable."""


def _type_of(path: Path) -> str:
    guessed = mimetypes.guess_type(path.name)[0] or ""
    if guessed not in VIDEO_TYPES:
        raise SampleRefused(f"{path.name} is not a video type uploads accept ({guessed or '?'}).")
    return guessed


async def sample_cut(
    slug: str,
    video: str,
    wait_seconds: float = 600,
    enqueue: MediaEnqueue = celery_enqueue,
) -> str:
    settings = get_settings()
    if settings.environment in ("staging", "production"):
        raise SampleRefused("Refused: sample cuts are for development and tests only (D-077).")
    path = Path(video)
    content_type = _type_of(path)
    try:
        data = await asyncio.to_thread(path.read_bytes)
    except OSError as err:
        raise SampleRefused(f"Cannot read {video}: {err}") from err
    sha = composite_hex([hashlib.sha256(data).hexdigest()])

    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    storage = Storage(settings)
    try:
        async with sessions() as db:
            title = (await db.scalars(select(Title).where(Title.slug == slug))).first()
            if title is None:
                raise SampleRefused(f"No title with the slug {slug}.")
            licence = await db.get(Licence, title.id)
            if licence is None:
                raise SampleRefused(f"{slug} has no licence record.")
            upload_id = f"upl_{secrets.token_hex(8)}"
            key = f"sources/{title.id}/{upload_id}"
            await asyncio.to_thread(storage.put_source, key, path, content_type)
            at = datetime.now(UTC)
            db.add(
                UploadSession(
                    id=upload_id,
                    title_id=title.id,
                    user_id=None,
                    status="completed",
                    filename=path.name[:200],
                    size=len(data),
                    content_type=content_type,
                    duration_sec=0,
                    width=0,
                    height=0,
                    part_size=len(data),
                    part_count=1,
                    storage_key=key,
                    storage_upload_id="operator",
                    rights_basis="licensed",
                    rights_confirmed_at=at,
                    licence_title_id=licence.title_id,
                    licence_snapshot={
                        "licence_type": licence.licence_type,
                        "source": licence.source,
                        "proof_url": licence.proof_url,
                        "owner": licence.owner,
                        "starts_at": licence.starts_at.isoformat(),
                        "ends_at": licence.ends_at.isoformat(),
                    },
                    expires_at=at + timedelta(days=1),
                    completed_at=at,
                )
            )
            await db.flush()
            asset = MediaAsset(
                id=f"ast_{secrets.token_hex(8)}",
                title_id=title.id,
                upload_id=upload_id,
                uploaded_by=None,
                bucket=storage.uploads_bucket,
                storage_key=key,
                filename=path.name[:200],
                size=len(data),
                content_type=content_type,
                sha256=sha,
                status="checking",
                duration_sec=0,
                width=0,
                height=0,
                rights_basis="licensed",
                licence_title_id=licence.title_id,
            )
            db.add(asset)
            await db.flush()
            job = ProcessingJob(
                id=f"job_{secrets.token_hex(8)}",
                title_id=title.id,
                asset_id=asset.id,
                stage="probe",
                progress=0,
                # Planned from the probe's real size (check_upload).
                ladder=[],
                attempts=0,
            )
            db.add(job)
            await record(
                db,
                actor=None,
                action="upload.sample_cut_cli",
                target_type="title",
                target_id=title.id,
                details={"upload": upload_id, "job": job.id, "file": path.name},
            )
            await db.commit()
            job_id, asset_id = job.id, asset.id
        enqueue(job_id, "probe")

        deadline = time.monotonic() + wait_seconds
        while time.monotonic() < deadline:
            async with sessions() as db:
                job_now = await db.get(ProcessingJob, job_id)
                asset_now = await db.get(MediaAsset, asset_id)
                if job_now is not None and job_now.stage == "failed":
                    raise SampleRefused(f"The cut failed: {job_now.error}")
                if asset_now is not None and asset_now.published_at is not None:
                    return f"{slug} plays its new cut ({asset_id}, job {job_id})."
            await asyncio.sleep(2)
        raise SampleRefused(f"Not published within {wait_seconds:.0f} s (job {job_id}).")
    finally:
        await engine.dispose()

"""Ad pictures (D-111): converting an uploaded picture in the media sandbox, on the
`media_check` queue, like episode stills."""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.sandbox import Sandbox
from app.integrations.storage import Storage
from app.modules.ads import images
from app.workers.celery_app import celery_app


async def _make(ad_id: str, request: str) -> str:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        return await images.make_ad_image(
            async_sessionmaker(engine, expire_on_commit=False),
            Storage(settings),
            Sandbox(settings),
            ad_id,
            request,
        )
    finally:
        await engine.dispose()


@celery_app.task(
    name="ads.make_image",
    acks_late=True,
    time_limit=60 * 5,
    autoretry_for=(OSError,),
    retry_backoff=True,
    max_retries=3,
)
def make_ad_image(ad_id: str, request: str) -> str:
    return asyncio.run(_make(ad_id, request))

"""Payout transfers and upkeep (D-117): sends one approved transfer, and every few minutes
promotes account changes, releases due reserves and re-drives transfers."""

import asyncio
import uuid
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.integrations.payments import payments_from_settings
from app.modules.email.service import celery_enqueue
from app.modules.payouts import transfers
from app.modules.payouts.runs import celery_transfer_queue
from app.workers.celery_app import celery_app


async def _run(what: str, transfer_id: str | None = None) -> Any:
    settings = get_settings()
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with httpx.AsyncClient(timeout=20) as http:
            payments = payments_from_settings(settings, http)
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                if what == "send":
                    if payments is None or transfer_id is None:
                        return "unavailable"
                    return await transfers.send(
                        db,
                        settings,
                        payments,
                        celery_enqueue,
                        celery_transfer_queue,
                        uuid.UUID(transfer_id),
                    )
                return await transfers.tick(
                    db, settings, payments, celery_enqueue, celery_transfer_queue
                )
    finally:
        await engine.dispose()


@celery_app.task(name="payouts.send_transfer")
def send_transfer(transfer_id: str) -> str:
    return str(asyncio.run(_run("send", transfer_id)))


@celery_app.task(name="payouts.tick")
def tick() -> dict[str, int]:
    result: dict[str, int] = asyncio.run(_run("tick"))
    return result

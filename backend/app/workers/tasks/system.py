"""System tasks."""

import time

from redis import Redis

from app.core.config import get_settings
from app.workers.celery_app import celery_app
from app.workers.heartbeat import HEARTBEAT_KEY, HEARTBEAT_TTL_SECONDS


def write_heartbeat(client: Redis, now: float | None = None) -> float:
    stamp = time.time() if now is None else now
    client.set(HEARTBEAT_KEY, f"{stamp:.3f}", ex=HEARTBEAT_TTL_SECONDS)
    return stamp


@celery_app.task(name="system.heartbeat", ignore_result=True)
def heartbeat() -> None:
    client: Redis = Redis.from_url(get_settings().redis_url, decode_responses=True)
    try:
        write_heartbeat(client)
    finally:
        client.close()

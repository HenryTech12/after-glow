import time

from httpx import AsyncClient
from redis import Redis

from app.workers.heartbeat import HEARTBEAT_KEY
from app.workers.tasks.system import write_heartbeat
from tests.conftest import TEST_REDIS_URL


def _redis() -> Redis:
    return Redis.from_url(TEST_REDIS_URL, decode_responses=True)


async def test_live_reports_service(client: AsyncClient) -> None:
    response = await client.get("/api/v1/health/live")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "Afterglow", "environment": "test"}


async def test_ready_ok_against_real_postgres_and_redis(client: AsyncClient) -> None:
    redis = _redis()
    write_heartbeat(redis)
    try:
        response = await client.get("/api/v1/health/ready")
    finally:
        redis.delete(HEARTBEAT_KEY)
        redis.close()
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "checks": {"database": "ok", "redis": "ok", "worker": "ok"},
    }


async def test_ready_reports_missing_and_stale_worker_without_failing(
    client: AsyncClient,
) -> None:
    redis = _redis()
    redis.delete(HEARTBEAT_KEY)
    try:
        missing = await client.get("/api/v1/health/ready")
        write_heartbeat(redis, now=time.time() - 3600)
        stale = await client.get("/api/v1/health/ready")
    finally:
        redis.delete(HEARTBEAT_KEY)
        redis.close()
    assert missing.status_code == 200
    assert missing.json()["checks"]["worker"] == "missing"
    assert stale.status_code == 200
    assert stale.json()["checks"]["worker"] == "stale"


async def test_ready_is_503_when_dependencies_are_down(broken_client: AsyncClient) -> None:
    response = await broken_client.get("/api/v1/health/ready")
    assert response.status_code == 503
    assert response.json() == {
        "status": "unavailable",
        "checks": {"database": "down", "redis": "down", "worker": "unknown"},
    }


async def test_live_stays_up_when_dependencies_are_down(broken_client: AsyncClient) -> None:
    response = await broken_client.get("/api/v1/health/live")
    assert response.status_code == 200

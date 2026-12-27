"""The Redis pool queues a burst instead of failing it (found by the party load test)."""

import asyncio

import pytest
from redis.asyncio import BlockingConnectionPool

from app.core.redis import create_redis
from tests.conftest import make_settings


def test_the_pool_blocks_and_is_sized_from_settings() -> None:
    settings = make_settings(redis_max_connections=12, redis_pool_timeout=2.5)
    redis = create_redis(settings)
    pool = redis.connection_pool
    assert isinstance(pool, BlockingConnectionPool)
    assert pool.max_connections == 12
    assert pool.timeout == 2.5
    assert redis.auto_close_connection_pool


@pytest.mark.parametrize(
    ("field", "value"), [("redis_max_connections", 5), ("redis_pool_timeout", 0.0)]
)
def test_out_of_range_pool_settings_are_refused(field: str, value: float) -> None:
    with pytest.raises(ValueError, match=field.upper()):
        make_settings(**{field: value})


async def test_more_callers_than_connections_wait_and_all_succeed() -> None:
    settings = make_settings(redis_max_connections=10, redis_pool_timeout=10)
    redis = create_redis(settings)
    try:
        # 200 callers at once on 10 connections: redis-py's default pool raised
        # MaxConnectionsError here; a blocking pool makes them take turns.
        replies = await asyncio.gather(*(redis.ping() for _ in range(200)))
        assert all(replies)
    finally:
        await redis.aclose()

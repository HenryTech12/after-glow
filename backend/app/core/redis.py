"""Async Redis client."""

from redis.asyncio import BlockingConnectionPool, Redis

from app.core.config import Settings


def create_redis(settings: Settings) -> "Redis":
    """A client over a blocking pool: past REDIS_MAX_CONNECTIONS in use, a caller waits up to
    REDIS_POOL_TIMEOUT for a free connection instead of failing at once (redis-py's default
    pool raises MaxConnectionsError at 100, which turned a sign-in burst into 500s)."""
    pool = BlockingConnectionPool.from_url(
        settings.redis_url,
        max_connections=settings.redis_max_connections,
        timeout=settings.redis_pool_timeout,
        decode_responses=True,
        socket_connect_timeout=settings.health_check_timeout,
        socket_timeout=settings.health_check_timeout,
        health_check_interval=30,
    )
    return Redis.from_pool(pool)

"""Fixed-window rate limits in Redis (spec 13: auth, codes, chat, comments, AI...).

Each limit is a counter per key and window: INCR, with the expiry set on the first hit, in one
round trip. A request over the limit gets 429 RATE_LIMITED with Retry-After.
"""

import hashlib
from dataclasses import dataclass

from redis.asyncio import Redis

from app.core.errors import AppError


@dataclass(frozen=True)
class Limit:
    name: str
    limit: int
    window_seconds: int


def _key(limit: Limit, subject: str) -> str:
    # Subjects can be emails or IPs: hash them so Redis keys hold no personal data.
    digest = hashlib.sha256(subject.encode()).hexdigest()[:32]
    return f"rl:{limit.name}:{digest}"


async def hit(redis: Redis, limit: Limit, subject: str) -> tuple[bool, int]:
    """Counts one hit; returns (allowed, seconds until the window resets)."""
    key = _key(limit, subject)
    async with redis.pipeline(transaction=True) as pipe:
        pipe.incr(key)
        pipe.expire(key, limit.window_seconds, nx=True)
        pipe.ttl(key)
        count, _, ttl = await pipe.execute()
    return int(count) <= limit.limit, max(int(ttl), 1)


async def count(redis: Redis, limit: Limit, subject: str) -> int:
    value = await redis.get(_key(limit, subject))
    return int(value) if value else 0


async def clear(redis: Redis, limit: Limit, subject: str) -> None:
    await redis.delete(_key(limit, subject))


def limited(retry_after: int, message: str = "Too many requests. Try again shortly.") -> AppError:
    return AppError(
        "RATE_LIMITED", message, status_code=429, details={"retry_after_sec": retry_after}
    )


async def enforce(redis: Redis, limit: Limit, subject: str, message: str | None = None) -> None:
    allowed, retry_after = await hit(redis, limit, subject)
    if not allowed:
        raise limited(retry_after, message or "Too many requests. Try again shortly.")

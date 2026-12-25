"""Redis cache for catalogue reads (Phase B exit criterion; D-067).

- **Keys** carry what changes an answer: the endpoint, its query, the viewer's territory and age
  ceiling, and the catalogue generation: `cat:{gen}:{name}:{territory}:{ceiling}:{query hash}`.
- **Invalidation** is explicit: every Studio change and every licence or status change calls
  `invalidate`, which bumps the generation, so every older key is unreachable at once (and
  expires on its own TTL).
- **TTLs** are short and jittered (±20 % around CATALOGUE_CACHE_TTL), so entries made together
  do not all expire together, and never outlive the next licence start or end or scheduled
  publish time: an answer cached at 11:59 for a licence ending at 12:00 expires at 12:00.
- **Stampedes:** on a miss, one request computes the value under a short lock (single flight);
  the others wait briefly for it, then compute without caching if it has not appeared.
- **Redis down:** reads compute from Postgres directly; the cache only ever makes them faster.
"""

import asyncio
import hashlib
import json
import logging
import random
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from prometheus_client import Counter
from redis.asyncio import Redis
from redis.exceptions import RedisError

log = logging.getLogger(__name__)

GEN_KEY = "cat:gen"
LOCK_MS = 5000
WAIT_STEP = 0.025
WAIT_STEPS = 40  # one second in all
BOUNDARY_TTL = 300

CACHE_RESULTS = Counter(
    "afterglow_catalogue_cache_total", "Catalogue cache lookups", ["endpoint", "result"]
)


@dataclass(frozen=True)
class Scope:
    """Who an answer is for: their territory (ISO 3166-1 alpha-2) and age ceiling."""

    territory: str
    ceiling: int | None

    @property
    def key(self) -> str:
        return f"{self.territory}:{'none' if self.ceiling is None else self.ceiling}"


async def invalidate(redis: Redis) -> None:
    """Makes every cached catalogue answer stale. Call after the change has committed."""
    try:
        await redis.incr(GEN_KEY)
    except RedisError:
        # A missed bump leaves entries live until their TTL (at most 1.2 times CATALOGUE_CACHE_TTL).
        log.warning("catalogue cache invalidation failed", exc_info=True)


def jittered(base: int) -> int:
    return max(1, round(base * random.uniform(0.8, 1.2)))  # noqa: S311 (not security)


def _query_hash(params: dict[str, object]) -> str:
    raw = json.dumps(params, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:20]


Compute = Callable[[], Awaitable[str]]
Boundary = Callable[[], Awaitable[datetime | None]]


async def boundary_marker(redis: Redis, gen: str, next_boundary: Boundary) -> str:
    """The next licence start or end or scheduled publish time (epoch seconds), or "none", for
    this generation. Kept in Redis for at most BOUNDARY_TTL and never past the boundary itself:
    once it has passed, the next one is looked up."""
    key = f"cat:{gen}:boundary"
    raw = await redis.get(key)
    now = datetime.now(UTC).timestamp()
    if raw is not None and (str(raw) == "none" or float(raw) > now):
        return str(raw)
    at = await next_boundary()
    marker = "none" if at is None else str(at.timestamp())
    ex = BOUNDARY_TTL if at is None else max(1, min(BOUNDARY_TTL, int(at.timestamp() - now)))
    await redis.set(key, marker, ex=ex)
    return marker


async def version(redis: Redis, next_boundary: Boundary) -> str:
    """What every catalogue answer depends on besides its scope: the generation (bumped by
    every Studio, licence and status change) and the next licence boundary. A server render
    cached under this version is never served past either."""
    gen = str(await redis.get(GEN_KEY) or "0")
    return f"{gen}.{await boundary_marker(redis, gen, next_boundary)}"


async def _ttl(redis: Redis, gen: str, base: int, next_boundary: Boundary) -> int:
    raw = await boundary_marker(redis, gen, next_boundary)
    ttl = jittered(base)
    if raw != "none":
        until = float(raw) - datetime.now(UTC).timestamp()
        ttl = min(ttl, max(1, int(until)))
    return ttl


async def cached(
    redis: Redis,
    *,
    name: str,
    scope: Scope,
    params: dict[str, object],
    ttl: int,
    compute: Compute,
    next_boundary: Boundary,
) -> str:
    """The JSON answer for `name` + `params` + `scope`, from Redis or freshly computed."""
    value: str | None = None
    try:
        gen = str(await redis.get(GEN_KEY) or "0")
        key = f"cat:{gen}:{name}:{scope.key}:{_query_hash(params)}"
        hit = await redis.get(key)
        if hit is not None:
            CACHE_RESULTS.labels(name, "hit").inc()
            return str(hit)
        token = secrets.token_hex(8)
        if await redis.set(f"{key}:lock", token, nx=True, px=LOCK_MS):
            CACHE_RESULTS.labels(name, "miss").inc()
            value = await compute()
            try:
                await redis.set(key, value, ex=await _ttl(redis, gen, ttl, next_boundary))
            finally:
                if await redis.get(f"{key}:lock") == token:
                    await redis.delete(f"{key}:lock")
            return value
        for _ in range(WAIT_STEPS):
            await asyncio.sleep(WAIT_STEP)
            hit = await redis.get(key)
            if hit is not None:
                CACHE_RESULTS.labels(name, "waited").inc()
                return str(hit)
        CACHE_RESULTS.labels(name, "timeout").inc()
    except RedisError:
        CACHE_RESULTS.labels(name, "redis_error").inc()
        log.warning("catalogue cache unavailable; reading from Postgres", exc_info=True)
    # Computed already when Redis failed only while storing it.
    return value if value is not None else await compute()

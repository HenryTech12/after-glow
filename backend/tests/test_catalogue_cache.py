"""The catalogue cache (D-067): hits, explicit invalidation, single flight on a miss, TTLs capped
at the next licence boundary, and reads that still work when Redis is down."""

import asyncio
from datetime import UTC, datetime, timedelta

from redis.asyncio import Redis

from app.modules.catalogue.cache import Scope, cached, invalidate, jittered
from tests.conftest import TEST_REDIS_URL, Stack

SCOPE = Scope("NG", None)


class Source:
    """Counts how often the database would be asked."""

    def __init__(self, delay: float = 0) -> None:
        self.calls = 0
        self.delay = delay

    async def __call__(self) -> str:
        self.calls += 1
        await asyncio.sleep(self.delay)
        return f'{{"n": {self.calls}}}'


async def no_boundary() -> datetime | None:
    return None


async def read(redis: Redis, source: Source, scope: Scope = SCOPE, **params: object) -> str:
    return await cached(
        redis,
        name="titles",
        scope=scope,
        params=params,
        ttl=60,
        compute=source,
        next_boundary=no_boundary,
    )


async def test_hits_and_invalidation(stack: Stack) -> None:
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    source = Source()
    assert await read(redis, source, q="a") == '{"n": 1}'
    assert await read(redis, source, q="a") == '{"n": 1}'
    assert source.calls == 1
    # Other queries, territories and ceilings are other answers.
    await read(redis, source, q="b")
    await read(redis, source, Scope("GH", None), q="a")
    await read(redis, source, Scope("NG", 10), q="a")
    assert source.calls == 4
    await invalidate(redis)
    assert await read(redis, source, q="a") == '{"n": 5}'
    await redis.aclose()


async def test_single_flight_on_a_miss(stack: Stack) -> None:
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    source = Source(delay=0.2)
    answers = await asyncio.gather(*(read(redis, source, q="busy") for _ in range(20)))
    assert source.calls == 1
    assert set(answers) == {'{"n": 1}'}
    await redis.aclose()


async def test_ttls_are_jittered_and_end_at_the_next_boundary(stack: Stack) -> None:
    ttls = {jittered(60) for _ in range(200)}
    assert min(ttls) >= 48 and max(ttls) <= 72 and len(ttls) > 5
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)

    async def soon() -> datetime | None:
        return datetime.now(UTC) + timedelta(seconds=7)

    await cached(
        redis,
        name="home",
        scope=SCOPE,
        params={},
        ttl=60,
        compute=Source(),
        next_boundary=soon,
    )
    keys = [k async for k in redis.scan_iter("cat:*:home:*") if not k.endswith(":lock")]
    assert len(keys) == 1
    assert 0 < await redis.ttl(keys[0]) <= 7
    await redis.aclose()


async def test_reads_work_without_redis() -> None:
    down = Redis.from_url("redis://127.0.0.1:1/0", socket_connect_timeout=0.2)
    source = Source()
    assert await read(down, source, q="a") == '{"n": 1}'
    assert await read(down, source, q="a") == '{"n": 2}'
    await invalidate(down)  # logs, never raises
    await down.aclose()

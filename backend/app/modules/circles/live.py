"""Live figures in Redis (D-077): who is watching each title now (fed by playback heartbeats),
reaction totals waiting to be sent to a circle, and recent reaction activity for Home's
"Moments happening now"."""

import time

from redis.asyncio import Redis

MOMENT_BIN_SEC = 10
MOMENT_MINUTES = 5
_FLUSH = """
local v = redis.call('HGETALL', KEYS[1])
if #v > 0 then redis.call('DEL', KEYS[1]) end
return v
"""


def _watching_key(title_id: str) -> str:
    return f"watching:{title_id}"


async def mark_watching(redis: Redis, title_id: str, session_id: str, stale: int) -> None:
    now = time.time()
    key = _watching_key(title_id)
    async with redis.pipeline(transaction=False) as pipe:
        pipe.zadd(key, {session_id: now})
        pipe.zremrangebyscore(key, "-inf", now - stale)
        pipe.expire(key, stale * 2)
        await pipe.execute()


async def stop_watching(redis: Redis, title_id: str, session_id: str) -> None:
    await redis.zrem(_watching_key(title_id), session_id)


async def watching(redis: Redis, title_id: str, stale: int) -> int:
    return int(await redis.zcount(_watching_key(title_id), time.time() - stale, "+inf"))


async def watching_many(redis: Redis, title_ids: list[str], stale: int) -> dict[str, int]:
    since = time.time() - stale
    async with redis.pipeline(transaction=False) as pipe:
        for t in title_ids:
            pipe.zcount(_watching_key(t), since, "+inf")
        counts = await pipe.execute()
    return {t: int(c) for t, c in zip(title_ids, counts, strict=True)}


def _pending_key(title_id: str) -> str:
    return f"rt:react:{title_id}"


def _moments_key(minute: int) -> str:
    return f"moments:{minute}"


async def add_reactions(
    redis: Redis, title_id: str, counts: dict[str, int], at_sec: float, flush_ms: int
) -> None:
    """Counts reactions towards the next send to the circle and towards Moments."""
    total = sum(counts.values())
    minute = int(time.time() // 60)
    scene = f"{title_id}|{int(at_sec // MOMENT_BIN_SEC)}"
    async with redis.pipeline(transaction=False) as pipe:
        for emoji, n in counts.items():
            pipe.hincrby(_pending_key(title_id), emoji, n)
        pipe.pexpire(_pending_key(title_id), max(flush_ms * 5, 10_000))
        pipe.zincrby(_moments_key(minute), total, scene)
        pipe.expire(_moments_key(minute), (MOMENT_MINUTES + 1) * 60)
        await pipe.execute()


async def take_reactions(redis: Redis, title_id: str) -> dict[str, int]:
    """The reactions counted since the last send, emptied in the same step: when several API
    processes flush the same circle, each reaction is sent once."""
    raw = await redis.eval(_FLUSH, 1, _pending_key(title_id))
    pairs = [x.decode() if isinstance(x, bytes) else str(x) for x in raw]
    return {pairs[i]: int(pairs[i + 1]) for i in range(0, len(pairs), 2)}


async def hot_scenes(redis: Redis, limit: int) -> list[tuple[str, int, float]]:
    """(title_id, bin, reactions) of the busiest scenes in the last MOMENT_MINUTES minutes."""
    minute = int(time.time() // 60)
    keys = [_moments_key(minute - i) for i in range(MOMENT_MINUTES)]
    dest = f"moments:sum:{minute}"
    async with redis.pipeline(transaction=False) as pipe:
        pipe.zunionstore(dest, keys)
        pipe.expire(dest, 30)
        pipe.zrevrange(dest, 0, limit - 1, withscores=True)
        *_, rows = await pipe.execute()
    out = []
    for member, score in rows:
        name = member.decode() if isinstance(member, bytes) else str(member)
        title_id, _, scene = name.rpartition("|")
        if title_id and scene.isdigit():
            out.append((title_id, int(scene), float(score)))
    return out

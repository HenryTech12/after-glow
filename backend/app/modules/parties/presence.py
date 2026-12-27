"""Who is in a party room right now, camera slots and reaction totals, kept in Redis.

Presence: a sorted set per party, member = profile id, score = when that member's party socket
last checked in (the gateway renews it while the socket is open). Someone not heard from for
PARTY_PRESENCE_STALE_SECONDS is gone: that is what moves the host role on and ends a party
that everyone has left (service.settle).
"""

import time

from redis.asyncio import Redis

DAY = 86_400

_CLAIM = """
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 1 end
if redis.call('HLEN', KEYS[1]) < tonumber(ARGV[2]) then
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
  redis.call('EXPIRE', KEYS[1], 86400)
  return 1
end
return 0
"""


def _here(party_id: str) -> str:
    return f"party:here:{party_id}"


def _seen(party_id: str) -> str:
    return f"party:seen:{party_id}"


def _video(party_id: str) -> str:
    return f"party:video:{party_id}"


def _reactions(party_id: str) -> str:
    return f"party:rx:{party_id}"


def _moments(party_id: str) -> str:
    return f"party:rxt:{party_id}"


async def touch(redis: Redis, party_id: str, member: str, now: float | None = None) -> None:
    at = now if now is not None else time.time()
    pipe = redis.pipeline(transaction=False)
    pipe.zadd(_here(party_id), {member: at})
    pipe.expire(_here(party_id), DAY)
    pipe.set(_seen(party_id), str(at), ex=DAY)
    await pipe.execute()


async def drop(redis: Redis, party_id: str, member: str) -> None:
    pipe = redis.pipeline(transaction=False)
    pipe.zrem(_here(party_id), member)
    pipe.hdel(_video(party_id), member)
    await pipe.execute()


async def online(redis: Redis, party_id: str, stale: int, now: float | None = None) -> list[str]:
    """Members heard from within `stale` seconds, longest-present first."""
    at = now if now is not None else time.time()
    rows = await redis.zrangebyscore(_here(party_id), at - stale, "+inf")
    return [r.decode() if isinstance(r, bytes) else str(r) for r in rows]


async def last_seen(redis: Redis, party_id: str, member: str) -> float | None:
    score = await redis.zscore(_here(party_id), member)
    return float(score) if score is not None else None


async def ever_seen(redis: Redis, party_id: str) -> float | None:
    raw = await redis.get(_seen(party_id))
    return float(raw) if raw is not None else None


async def forget(redis: Redis, party_id: str) -> None:
    await redis.delete(
        _here(party_id),
        _seen(party_id),
        _video(party_id),
        _reactions(party_id),
        _moments(party_id),
    )


async def claim_camera(redis: Redis, party_id: str, member: str, slots: int) -> bool:
    if slots <= 0:
        return False
    claimed = await redis.eval(_CLAIM, 1, _video(party_id), member, slots, str(time.time()))
    return bool(claimed)


async def release_camera(redis: Redis, party_id: str, member: str) -> None:
    await redis.hdel(_video(party_id), member)


async def cameras(redis: Redis, party_id: str) -> set[str]:
    rows = await redis.hkeys(_video(party_id))
    return {r.decode() if isinstance(r, bytes) else str(r) for r in rows}


async def react(redis: Redis, party_id: str, emoji: str, at_sec: float) -> None:
    pipe = redis.pipeline(transaction=False)
    pipe.hincrby(_reactions(party_id), emoji, 1)
    pipe.expire(_reactions(party_id), 2 * DAY)
    pipe.hincrby(_moments(party_id), str(int(at_sec // 60)), 1)
    pipe.expire(_moments(party_id), 2 * DAY)
    await pipe.execute()


async def reaction_totals(redis: Redis, party_id: str) -> tuple[dict[str, int], int | None]:
    """Reactions by emoji, and the minute of the film with the most of them."""
    raw = await redis.hgetall(_reactions(party_id))
    totals = {(k.decode() if isinstance(k, bytes) else str(k)): int(v) for k, v in raw.items()}
    moments = await redis.hgetall(_moments(party_id))
    peak: int | None = None
    if moments:
        minute, _count = max(
            ((int(k), int(v)) for k, v in moments.items()), key=lambda kv: (kv[1], -kv[0])
        )
        peak = minute * 60 + 30
    return totals, peak


async def lock(redis: Redis, party_id: str, seconds: int = 10) -> bool:
    """One settle at a time per party, across API processes and the beat worker."""
    return bool(await redis.set(f"party:settle:{party_id}", "1", nx=True, ex=seconds))

"""How many streams an account is playing right now (spec 8.7, D-075).

One Redis sorted set per account: members are playback session ids, scores the time each was
last heard from. Claiming a slot runs as one Lua script, so two devices starting at the same
moment cannot both slip under the limit. A stream that goes quiet (tab closed without saying
so, phone out of signal) stops counting PLAYBACK_STALE_SECONDS after its last heartbeat. A
stream paused for PLAYBACK_PAUSED_RELEASE_SECONDS gives its slot back while staying open
(D-076): its heartbeats say when its pause began, and playing again claims a slot anew.
"""

import uuid

from redis.asyncio import Redis

# KEYS[1] the account's set; ARGV: session, now, stale-before, limit, ttl.
# Returns 1 when the session holds a slot (new or already), 0 when the account is at its limit.
_CLAIM = """
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[3])
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
  redis.call('EXPIRE', KEYS[1], ARGV[5])
  return 1
end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[5])
return 1
"""


def _key(user_id: uuid.UUID) -> str:
    return f"streams:{user_id}"


async def claim(
    redis: Redis, user_id: uuid.UUID, session_id: str, now: float, stale: int, limit: int
) -> bool:
    """Takes or keeps a slot for the session; False when the account already plays `limit`."""
    result = await redis.eval(
        _CLAIM, 1, _key(user_id), session_id, now, now - stale, limit, stale * 2
    )
    return bool(int(result))


async def release(redis: Redis, user_id: uuid.UUID, session_id: str) -> None:
    await redis.zrem(_key(user_id), session_id)


async def active(redis: Redis, user_id: uuid.UUID, now: float, stale: int) -> list[str]:
    """Session ids still counting, oldest first."""
    members = await redis.zrangebyscore(_key(user_id), now - stale, "+inf")
    return [m.decode() if isinstance(m, bytes) else str(m) for m in members]


def _paused_key(session_id: str) -> str:
    return f"streams:paused:{session_id}"


async def paused_for(redis: Redis, session_id: str, now: float, ttl: int) -> float:
    """Seconds this session has been paused, counted from the first paused heartbeat."""
    key = _paused_key(session_id)
    await redis.set(key, now, nx=True, ex=ttl)
    since = await redis.get(key)
    return max(0.0, now - float(since)) if since is not None else 0.0


async def playing_again(redis: Redis, session_id: str) -> None:
    await redis.delete(_paused_key(session_id))

"""Open realtime sockets per account and per guest IP (D-077), counted across every API
process in Redis.

Each socket holds a lease: a member of a sorted set scored by when it expires. A socket's
process renews its leases while it is open and drops them when it closes; a crashed process's
leases lapse after LEASE_SECONDS, so a count never sticks. Checking and taking a lease is one
script, so two sockets opening at once cannot both take the last place.

Signed-in sockets count against their account (REALTIME_CONNECTIONS_PER_ACCOUNT, default 5);
guests against their IP address (REALTIME_GUEST_CONNECTIONS_PER_IP, default 10), which is
kept only as a keyed hash."""

import hashlib
import hmac
import time
import uuid
from dataclasses import dataclass

from redis.asyncio import Redis

from app.core.config import Settings

LEASE_SECONDS = 90
# Renewed this often while the socket is open.
RENEW_SECONDS = 30
CLOSE_CODE = 4429

_TAKE = """
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('EXPIRE', KEYS[1], ARGV[5])
return 1
"""


@dataclass(frozen=True)
class Lease:
    key: str
    member: str


@dataclass(frozen=True)
class Refused:
    code: str
    message: str
    limit: int


def key_for(settings: Settings, user_id: uuid.UUID | None, ip: str) -> tuple[str, int, str]:
    """The counter a socket belongs to, its cap, and the refusal code when it is full."""
    if user_id is not None:
        return (
            f"rt:conns:a:{user_id}",
            settings.realtime_connections_per_account,
            "CONNECTION_LIMIT_ACCOUNT",
        )
    digest = hmac.new(settings.secret_key.encode(), f"rt-ip:{ip}".encode(), hashlib.sha256)
    return (
        f"rt:conns:ip:{digest.hexdigest()[:24]}",
        settings.realtime_guest_connections_per_ip,
        "CONNECTION_LIMIT_IP",
    )


async def take(
    redis: Redis, settings: Settings, user_id: uuid.UUID | None, ip: str
) -> Lease | Refused:
    key, cap, code = key_for(settings, user_id, ip)
    now = time.time()
    member = uuid.uuid4().hex
    taken = await redis.eval(
        _TAKE, 1, key, str(now), str(cap), str(now + LEASE_SECONDS), member, str(LEASE_SECONDS)
    )
    if int(taken) == 1:
        return Lease(key=key, member=member)
    who = "this account" if user_id is not None else "this network"
    return Refused(
        code=code,
        message=f"Too many live connections from {who}. Close another tab or device.",
        limit=cap,
    )


async def renew(redis: Redis, leases: list[Lease]) -> None:
    if not leases:
        return
    until = time.time() + LEASE_SECONDS
    async with redis.pipeline(transaction=False) as pipe:
        for lease in leases:
            pipe.zadd(lease.key, {lease.member: until}, xx=True)
            pipe.expire(lease.key, LEASE_SECONDS)
        await pipe.execute()


async def release(redis: Redis, lease: Lease) -> None:
    await redis.zrem(lease.key, lease.member)

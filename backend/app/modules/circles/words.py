"""The blocked words circle comments are checked against (D-077): the built-in list
(filters.BLOCKED_WORDS, fixed), CIRCLE_BLOCKED_WORDS (operators' defaults, fixed) and the
circle_blocked_words table, which moderators manage in Studio.

Each API process keeps the merged list in memory and reloads it when the version in Redis
changes; Studio bumps the version on every change, so a word added in Studio applies to the
next comment on every process."""

import secrets
import time
from dataclasses import dataclass

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.circles.models import BlockedWord

VERSION_KEY = "circles:blocked-words:v"
# Reloaded at least this often even without a version change (a lost Redis write).
MAX_AGE_SECONDS = 300


@dataclass(frozen=True)
class WordList:
    words: frozenset[str]
    phrases: frozenset[str]


@dataclass
class _Cached:
    version: str
    loaded_at: float
    words: WordList


_cache: dict[str, _Cached] = {}


def split(entries: frozenset[str] | set[str]) -> WordList:
    return WordList(
        words=frozenset(e for e in entries if " " not in e),
        phrases=frozenset(e for e in entries if " " in e),
    )


async def version(redis: Redis) -> str:
    """The list's current version. A Redis without one (new, or flushed) gets a fresh random
    one, so no process keeps a list loaded before."""
    found = await redis.get(VERSION_KEY)
    if found is None:
        await redis.set(VERSION_KEY, secrets.token_hex(6), nx=True)
        found = await redis.get(VERSION_KEY)
    return found.decode() if isinstance(found, bytes) else str(found)


async def changed(redis: Redis) -> None:
    await redis.set(VERSION_KEY, secrets.token_hex(6))


async def current(db: AsyncSession, redis: Redis, settings: Settings) -> WordList:
    v = await version(redis)
    cached = _cache.get(settings.database_url)
    if (
        cached is not None
        and cached.version == v
        and time.monotonic() - cached.loaded_at < MAX_AGE_SECONDS
    ):
        return cached.words
    stored = set(await db.scalars(select(BlockedWord.word)))
    merged = split(stored | set(settings.circle_extra_words))
    _cache[settings.database_url] = _Cached(version=v, loaded_at=time.monotonic(), words=merged)
    return merged

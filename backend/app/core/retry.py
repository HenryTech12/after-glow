"""A bounded retry for transactions that Postgres aborts to resolve a lock conflict.

Postgres ends one of two transactions that wait on each other with `deadlock_detected` (40P01),
and a serializable one that cannot be ordered with `serialization_failure` (40001). Both mean
"run it again": the transaction was rolled back and changed nothing. Anything else is raised.
"""

import asyncio
import logging
import random
from collections.abc import Awaitable, Callable

from sqlalchemy.exc import DBAPIError

log = logging.getLogger(__name__)

RETRYABLE_SQLSTATES = frozenset({"40P01", "40001"})
ATTEMPTS = 5
BASE_DELAY = 0.05


def conflict_sqlstate(err: BaseException) -> str | None:
    """The SQLSTATE of a deadlock or serialization failure, None for any other error."""
    if not isinstance(err, DBAPIError):
        return None
    for e in (err.orig, getattr(err.orig, "__cause__", None)):
        code = getattr(e, "sqlstate", None) or getattr(e, "pgcode", None)
        if code in RETRYABLE_SQLSTATES:
            return str(code)
    return None


async def retry_conflicts[T](
    run: Callable[[], Awaitable[T]],
    what: str,
    *,
    attempts: int = ATTEMPTS,
    before_retry: Callable[[], Awaitable[None]] | None = None,
) -> T:
    """Runs `run` (one whole transaction, safe to repeat) until it gets past a deadlock or a
    serialization failure, at most `attempts` times, with a short jittered back-off. Each
    retry is logged; the last failure is raised."""
    for attempt in range(1, attempts + 1):
        try:
            return await run()
        except DBAPIError as err:
            code = conflict_sqlstate(err)
            if code is None or attempt == attempts:
                if code is not None:
                    log.error(
                        "%s: lock conflict %s, giving up after %d attempts", what, code, attempt
                    )
                raise
            delay = BASE_DELAY * 2 ** (attempt - 1) * random.uniform(0.5, 1.5)  # noqa: S311 (jitter, not a secret)
            log.warning(
                "%s: lock conflict %s, retrying (attempt %d of %d) in %.0f ms",
                what,
                code,
                attempt + 1,
                attempts,
                delay * 1000,
            )
            if before_retry is not None:
                await before_retry()
            await asyncio.sleep(delay)
    raise AssertionError("unreachable")

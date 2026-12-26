"""The bounded retry on lock conflicts: a real Postgres deadlock is recognised and run again,
other errors are not, and it gives up after its attempts."""

import asyncio
import logging
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.core import retry
from app.core.retry import conflict_sqlstate, retry_conflicts
from tests.conftest import TEST_DATABASE_URL


@pytest.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    e = create_async_engine(TEST_DATABASE_URL)
    async with e.begin() as conn:
        await conn.execute(text("DROP TABLE IF EXISTS retry_probe"))
        await conn.execute(text("CREATE TABLE retry_probe (id int PRIMARY KEY, v int)"))
        await conn.execute(text("INSERT INTO retry_probe VALUES (1, 0), (2, 0)"))
    yield e
    async with e.begin() as conn:
        await conn.execute(text("DROP TABLE retry_probe"))
    await e.dispose()


async def deadlock(engine: AsyncEngine) -> tuple[BaseException | None, BaseException | None]:
    """Two transactions locking the same two rows in opposite orders: Postgres ends one."""
    both = asyncio.Barrier(2)

    async def take(first: int, second: int) -> None:
        async with engine.begin() as conn:
            await conn.execute(text("UPDATE retry_probe SET v = v + 1 WHERE id = :i"), {"i": first})
            await both.wait()
            await conn.execute(
                text("UPDATE retry_probe SET v = v + 1 WHERE id = :i"), {"i": second}
            )

    a, b = await asyncio.gather(take(1, 2), take(2, 1), return_exceptions=True)
    return (
        a if isinstance(a, BaseException) else None,
        b if isinstance(b, BaseException) else None,
    )


async def test_a_real_deadlock_is_recognised(engine: AsyncEngine) -> None:
    errors = [e for e in await deadlock(engine) if e is not None]
    assert len(errors) == 1
    assert conflict_sqlstate(errors[0]) == "40P01"


async def test_the_loser_of_a_deadlock_runs_again_and_both_succeed(
    engine: AsyncEngine, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="app.core.retry")
    both = asyncio.Barrier(2)
    first_try = {1: True, 2: True}

    async def take(first: int, second: int) -> None:
        async with engine.begin() as conn:
            await conn.execute(text("UPDATE retry_probe SET v = v + 1 WHERE id = :i"), {"i": first})
            if first_try[first]:
                first_try[first] = False
                await both.wait()
            await conn.execute(
                text("UPDATE retry_probe SET v = v + 1 WHERE id = :i"), {"i": second}
            )

    await asyncio.gather(
        retry_conflicts(lambda: take(1, 2), "one"), retry_conflicts(lambda: take(2, 1), "two")
    )
    async with engine.connect() as conn:
        total = (await conn.execute(text("SELECT sum(v) FROM retry_probe"))).scalar_one()
    assert total == 4  # each transaction committed once, and only once
    assert any("lock conflict 40P01, retrying" in r.getMessage() for r in caplog.records)


class FakeOrig(Exception):
    def __init__(self, sqlstate: str) -> None:
        super().__init__(sqlstate)
        self.sqlstate = sqlstate


def db_error(sqlstate: str) -> DBAPIError:
    return DBAPIError("UPDATE …", {}, FakeOrig(sqlstate))


async def test_serialization_failures_retry_other_errors_do_not_and_it_gives_up(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(retry, "BASE_DELAY", 0.001)
    calls = []

    async def flaky() -> str:
        calls.append(1)
        if len(calls) < 3:
            raise db_error("40001")
        return "ok"

    assert await retry_conflicts(flaky, "flaky") == "ok" and len(calls) == 3

    unique = 0

    async def duplicate() -> None:
        nonlocal unique
        unique += 1
        raise IntegrityError("INSERT …", {}, FakeOrig("23505"))

    with pytest.raises(IntegrityError):
        await retry_conflicts(duplicate, "duplicate")
    assert unique == 1

    stuck = 0

    async def always() -> None:
        nonlocal stuck
        stuck += 1
        raise db_error("40P01")

    caplog.set_level(logging.ERROR, logger="app.core.retry")
    with pytest.raises(DBAPIError):
        await retry_conflicts(always, "stuck", attempts=3)
    assert stuck == 3
    assert any("giving up after 3 attempts" in r.getMessage() for r in caplog.records)

    rolled_back = 0

    async def rollback() -> None:
        nonlocal rolled_back
        rolled_back += 1

    calls.clear()
    await retry_conflicts(flaky, "flaky", before_retry=rollback)
    assert rolled_back == 2

import asyncio

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from tests.conftest import TEST_DATABASE_URL


def _config() -> Config:
    config = Config("alembic.ini")
    config.attributes["database_url"] = TEST_DATABASE_URL
    return config


async def _extensions() -> set[str]:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = await conn.execute(text("SELECT extname FROM pg_extension"))
        names = {row[0] for row in rows}
    await engine.dispose()
    return names


def test_upgrade_and_downgrade_round_trip() -> None:
    config = _config()
    command.upgrade(config, "head")
    assert {"pg_trgm", "unaccent", "citext"} <= asyncio.run(_extensions())
    command.downgrade(config, "base")
    assert not ({"pg_trgm", "unaccent", "citext"} & asyncio.run(_extensions()))
    command.upgrade(config, "head")


async def _model_drift() -> list[object]:
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    import app.main  # noqa: F401  (imports every module's models)
    from app.core.db import Base

    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        diff = await conn.run_sync(
            lambda sync: compare_metadata(MigrationContext.configure(sync), Base.metadata)
        )
    await engine.dispose()
    return list(diff)


def test_migrations_match_the_models() -> None:
    command.upgrade(_config(), "head")
    assert asyncio.run(_model_drift()) == []

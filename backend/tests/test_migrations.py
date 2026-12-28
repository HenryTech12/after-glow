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


async def _sql(statement: str, **params: object) -> list[tuple[object, ...]]:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        result = await conn.execute(text(statement), params)
        rows = [tuple(r) for r in result] if result.returns_rows else []
    await engine.dispose()
    return rows


_TITLE = (
    "INSERT INTO titles (id, slug, title, kind, status, year, runtime_min, age_rating, min_age, "
    "tagline, synopsis, country, original_language, quality, is_new, popularity, rating_avg, "
    "rating_count) VALUES (:id, :id, :id, 'movie', 'draft', 2026, 95, 'All', 0, '', '', 'NG', "
    "'en', 'HD', false, 0, 0, 0)"
)
_LICENCE = (
    "INSERT INTO licences (title_id, licence_type, source, proof_url, owner, starts_at, ends_at, "
    "territory_mode, tier, drm_required, downloads, clips, live_commentary, guest_playback, "
    "translation) VALUES (:id, :kind, 'Test source', 'https://example.org/licence', 'Owner', "
    "now(), now() + interval '1 year', 'deny', 'free', false, false, false, false, false, true)"
)


def test_direct_licences_migration_moves_owner_permission_and_clears_open_licences() -> None:
    """D-088 (0014): owner permission becomes a non-exclusive direct licence; public-domain and
    Creative Commons records lose their type, so those titles can't be published or shown."""
    config = _config()
    command.upgrade(config, "head")
    command.downgrade(config, "0013")
    kinds = {"mig-owner": "owner_permission", "mig-pd": "public_domain", "mig-cc": "cc_by_sa"}
    for title_id, kind in kinds.items():
        asyncio.run(_sql(_TITLE, id=title_id))
        asyncio.run(_sql(_LICENCE, id=title_id, kind=kind))
    try:
        command.upgrade(config, "0014")
        rows = asyncio.run(
            _sql("SELECT title_id, licence_type FROM licences WHERE title_id LIKE 'mig-%'")
        )
        got = {str(r[0]): r[1] for r in rows}
        assert got == {"mig-owner": "direct_non_exclusive", "mig-pd": None, "mig-cc": None}
        command.downgrade(config, "0013")
        assert asyncio.run(
            _sql("SELECT licence_type FROM licences WHERE title_id = 'mig-owner'")
        ) == [("owner_permission",)]
    finally:
        command.upgrade(config, "head")
        asyncio.run(_sql("DELETE FROM licences WHERE title_id LIKE 'mig-%'"))
        asyncio.run(_sql("DELETE FROM titles WHERE id LIKE 'mig-%'"))

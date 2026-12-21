from app.core.config import Settings
from tests.conftest import make_settings


def test_cors_origins_accept_comma_separated_env(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setenv("CORS_ORIGINS", "https://a.example, https://b.example")
    assert Settings().cors_origins == ["https://a.example", "https://b.example"]


def test_brand_name_is_configurable() -> None:
    assert make_settings(brand_name="Lumen").brand_name == "Lumen"


def test_broker_defaults_to_redis() -> None:
    settings = make_settings(redis_url="redis://cache:6379/0")
    assert settings.broker_url == "redis://cache:6379/0"
    assert make_settings(celery_broker_url="redis://broker:6379/1").broker_url == (
        "redis://broker:6379/1"
    )


def test_hsts_only_in_production() -> None:
    assert make_settings(environment="production").is_production
    assert not make_settings().is_production

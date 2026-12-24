import base64

import pytest
from pydantic import ValidationError

from app.core.config import DEV_DATA_ENCRYPTION_KEY, DEV_SECRET_KEY, Settings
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


DEPLOYED = {
    "environment": "production",
    "secret_key": "k" * 48,
    "data_encryption_key": base64.urlsafe_b64encode(b"\x01" * 32).decode(),
    "turnstile_secret_key": "turnstile-secret",
}


def test_hsts_only_in_production() -> None:
    assert make_settings(**DEPLOYED).is_production
    assert not make_settings().is_production


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"secret_key": DEV_SECRET_KEY}, "SECRET_KEY"),
        ({"secret_key": "short"}, "SECRET_KEY"),
        ({"data_encryption_key": DEV_DATA_ENCRYPTION_KEY}, "DATA_ENCRYPTION_KEY"),
        ({"email_provider": "brevo"}, "BREVO_API_KEY"),
        ({"turnstile_secret_key": ""}, "TURNSTILE_SECRET_KEY"),
    ],
)
def test_deployed_settings_refuse_placeholder_secrets(
    override: dict[str, str], message: str
) -> None:
    with pytest.raises(ValidationError, match=message):
        make_settings(**{**DEPLOYED, **override})


def test_encryption_key_must_be_32_bytes() -> None:
    with pytest.raises(ValidationError, match="32 bytes"):
        make_settings(data_encryption_key=base64.urlsafe_b64encode(b"short").decode())


def test_secure_cookies_when_deployed() -> None:
    assert make_settings(**DEPLOYED).cookie_secure
    assert not make_settings().cookie_secure

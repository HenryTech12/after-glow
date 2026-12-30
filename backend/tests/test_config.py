import base64

import pytest
from pydantic import ValidationError

from app.core.config import (
    DEV_DATA_ENCRYPTION_KEY,
    DEV_MEDIA_TOKEN_KEYS,
    DEV_SECRET_KEY,
    Settings,
)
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
    "render_key": "r" * 40,
    "s3_access_key": "r2-access-key-id",
    "s3_secret_key": "r2-secret-access-key",
    "media_token_keys": "k1:" + "m" * 48,
    "livekit_api_key": "APIlivekitkey",
    "livekit_api_secret": "l" * 40,
}


def test_hsts_on_staging_and_production_only() -> None:
    assert make_settings(**DEPLOYED).is_production
    assert make_settings(**DEPLOYED).cookie_secure
    assert make_settings(**{**DEPLOYED, "environment": "staging"}).cookie_secure
    assert not make_settings().is_production
    assert not make_settings().cookie_secure


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"secret_key": DEV_SECRET_KEY}, "SECRET_KEY"),
        ({"secret_key": "short"}, "SECRET_KEY"),
        ({"data_encryption_key": DEV_DATA_ENCRYPTION_KEY}, "DATA_ENCRYPTION_KEY"),
        ({"email_provider": "brevo"}, "BREVO_API_KEY"),
        ({"turnstile_secret_key": ""}, "TURNSTILE_SECRET_KEY"),
        ({"s3_access_key": ""}, "S3_ACCESS_KEY"),
        ({"s3_secret_key": "afterglow-dev-secret"}, "S3_ACCESS_KEY and S3_SECRET_KEY"),
        ({"media_token_keys": DEV_MEDIA_TOKEN_KEYS}, "MEDIA_TOKEN_KEYS must be set"),
        ({"livekit_api_key": "devkey"}, "LIVEKIT_API_KEY"),
        ({"livekit_api_secret": "secret"}, "LIVEKIT_API_KEY"),
        ({"media_token_keys": "k1:too-short-for-a-deployment"}, "32\\+ random characters"),
        ({"media_token_keys": "k2:" + "n" * 40 + ",k1:short-old-key-12"}, "32\\+ random"),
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


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_render_key_is_required_when_deployed(environment: str) -> None:
    settings = {**DEPLOYED, "environment": environment}
    assert make_settings(**settings).render_key == "r" * 40
    for missing in (None, ""):
        with pytest.raises(ValidationError, match="RENDER_KEY must be set"):
            make_settings(**{**settings, "render_key": missing})
    with pytest.raises(ValidationError, match="RENDER_KEY must be 32"):
        make_settings(**{**settings, "render_key": "short"})
    with pytest.raises(ValidationError, match="RENDER_KEY_PREVIOUS must be 32"):
        make_settings(**{**settings, "render_key_previous": "short"})
    with pytest.raises(ValidationError, match="must differ"):
        make_settings(**{**settings, "render_key_previous": "r" * 40})
    # Development needs none: server renders then count as the web server's own.
    assert make_settings().render_key is None


def test_upload_part_size_limits() -> None:
    # S3 and R2: parts of 5 MiB to 5 GiB, at most 10,000 of them.
    with pytest.raises(ValidationError, match="UPLOAD_PART_SIZE"):
        make_settings(upload_part_size=1024 * 1024)
    with pytest.raises(ValidationError, match="10,000 parts"):
        make_settings(upload_part_size=5 * 1024 * 1024, upload_max_bytes=60 * 1024**3)
    assert make_settings().upload_part_size == 8 * 1024 * 1024


def test_storage_origins_default_to_the_web_origins() -> None:
    s = make_settings(cors_origins="https://afterglow.example")
    assert s.storage_origins == ["https://afterglow.example"]
    s = make_settings(storage_cors_origins="https://a.example,https://b.example")
    assert s.storage_origins == ["https://a.example", "https://b.example"]


def test_calls_can_be_switched_off_without_livekit_keys() -> None:
    off = make_settings(**{**DEPLOYED, "livekit_url": "", "livekit_api_key": "devkey"})
    assert off.livekit_url == ""


def test_party_sizes_are_bounded() -> None:
    with pytest.raises(ValidationError, match="PARTY_MAX_MEMBERS"):
        make_settings(party_max_members=1)
    with pytest.raises(ValidationError, match="PARTY_VIDEO_SLOTS"):
        make_settings(party_max_members=4, party_video_slots=6)


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_payout_withholding_must_be_stated_when_deployed_with_payments(environment: str) -> None:
    paystack = {
        **DEPLOYED,
        "environment": environment,
        "public_web_url": "https://afterglow.example",
        "payments_provider": "paystack",
        "paystack_secret_key": "sk_test_0123456789abcdefgh",
        "paystack_base_url": "https://api.paystack.co",
        "payments_return_url": "https://afterglow.example/billing/return",
    }
    with pytest.raises(ValidationError, match="PAYOUT_WITHHOLDING_PCT must be set"):
        make_settings(**paystack)
    # Zero is an answer, as long as it is given.
    assert make_settings(**paystack, payout_withholding_pct=0).withholding_pct == 0
    assert make_settings(**paystack, payout_withholding_pct=5).withholding_pct == 5
    with pytest.raises(ValidationError):
        make_settings(**paystack, payout_withholding_pct=60)
    # Without payments there is nothing to pay out; in development unset means 0.
    assert make_settings(**{**DEPLOYED, "environment": environment}).withholding_pct == 0
    assert make_settings().withholding_pct == 0


def test_payout_settings_are_checked() -> None:
    for bad in (
        {"payout_timezone": "Mars/Olympus"},
        {"payout_reserve_pct": 80},
        {"payout_transfer_attempts": 0},
        {"fraud_max_hours_per_day": 30},
    ):
        with pytest.raises(ValidationError):
            make_settings(**bad)


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_a_deployed_api_only_searches_the_real_youtube(environment: str) -> None:
    deployed = {**DEPLOYED, "environment": environment}
    with pytest.raises(ValidationError, match="YOUTUBE_BASE_URL"):
        make_settings(**deployed, youtube_base_url="http://localhost:9300")
    assert make_settings(**deployed).youtube_api_key is None
    # The stand-in is fine in development, and an empty key means the search is off.
    assert (
        make_settings(youtube_base_url="http://localhost:9300", youtube_api_key="").youtube_api_key
        is None
    )
    assert make_settings(youtube_own_channel_ids="UC1, UC2").youtube_own_channel_ids == [
        "UC1",
        "UC2",
    ]
    with pytest.raises(ValidationError):
        make_settings(youtube_daily_searches=200)

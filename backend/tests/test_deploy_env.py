"""deploy/check_env.py (D-097): the pre-deploy settings check, against the API's own rules."""

import base64
import importlib.util
import sys
from pathlib import Path

import pytest

from app.core.config import Settings

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_env", ROOT / "deploy" / "check_env.py")
assert _spec and _spec.loader
check_env = importlib.util.module_from_spec(_spec)
sys.modules["check_env"] = check_env
_spec.loader.exec_module(check_env)

MANIFEST = check_env.load_manifest()

COMPLETE = {
    "ENVIRONMENT": "production",
    "DATABASE_URL": "postgresql+asyncpg://app:pw-0123456789@ep-cool-1.eu-central-1.aws.neon.tech/afterglow?ssl=require",
    "SECRET_KEY": "s" * 48,
    "DATA_ENCRYPTION_KEY": base64.urlsafe_b64encode(b"\x07" * 32).decode(),
    "CORS_ORIGINS": "https://afterglow.film",
    "PUBLIC_WEB_URL": "https://afterglow.film",
    "PUBLIC_API_URL": "https://api.afterglow.film",
    "SESSION_COOKIE_DOMAIN": "afterglow.film",
    "SESSION_COOKIE_NAME": "ag_session",
    "TURNSTILE_SECRET_KEY": "0x4AAAAAAturnstilesecret",
    "RENDER_KEY": "r" * 40,
    "EMAIL_PROVIDER": "brevo",
    "BREVO_API_KEY": "xkeysib-abcdef0123456789",
    "BREVO_WEBHOOK_TOKEN": "brevo-webhook-token-for-tests-0123456789",
    "EMAIL_FROM_ADDRESS": "no-reply@afterglow.film",
    "S3_ENDPOINT_URL": "https://0123abcd.r2.cloudflarestorage.com",
    "S3_PUBLIC_ENDPOINT_URL": "https://0123abcd.r2.cloudflarestorage.com",
    "S3_REGION": "auto",
    "S3_ACCESS_KEY": "r2accesskeyid0123",
    "S3_SECRET_KEY": "r2secretaccesskey0123456789",
    "S3_BUCKET_MEDIA": "afterglow-media",
    "S3_BUCKET_UPLOADS": "afterglow-uploads",
    "MEDIA_PUBLIC_URL": "https://media.afterglow.film",
    "MEDIA_TOKEN_KEYS": "k1:" + "m" * 48,
    "LIVEKIT_URL": "wss://afterglow-abc.livekit.cloud",
    "LIVEKIT_API_URL": "https://afterglow-abc.livekit.cloud",
    "LIVEKIT_API_KEY": "APIabc123",
    "LIVEKIT_API_SECRET": "l" * 40,
    "LLM_PROVIDER": "none",
    "PAYMENTS_PROVIDER": "none",
    "VAT_RATE_PCT": "7.5",
    "SENTRY_DSN": "https://key@o1.ingest.de.sentry.io/2",
    "COUNTRY_HEADER": "cf-ipcountry",
    "CITY_HEADER": "cf-ipcity",
    "CLIENT_IP_HEADER": "cf-connecting-ip",
    "TUNNEL_TOKEN": "eyJhIjoiYWJjIn0tunneltoken",
}


def test_a_complete_set_passes_and_the_api_accepts_it(monkeypatch: pytest.MonkeyPatch) -> None:
    assert check_env.check("server", COMPLETE, MANIFEST, "production") == []
    # What the checker passes, the API's own startup validation passes too.
    for name, value in COMPLETE.items():
        monkeypatch.setenv(name, value)
    settings = Settings(_env_file=None)
    assert settings.environment == "production"
    assert settings.client_ip_header == "cf-connecting-ip"


@pytest.mark.parametrize("name", sorted(MANIFEST["groups"]["server"]))
def test_every_server_setting_is_required(name: str) -> None:
    values = {k: v for k, v in COMPLETE.items() if k != name}
    problems = check_env.check("server", values, MANIFEST, "production")
    optional = {
        "GROQ_API_KEY",  # only with LLM_PROVIDER=groq
        "PAYSTACK_SECRET_KEY",  # only with PAYMENTS_PROVIDER=paystack
        "PAYMENTS_RETURN_URL",
        "PREMIUM_MONTHLY_PRICE_NGN",  # the API's defaults apply
        "PREMIUM_YEARLY_PRICE_NGN",
        "PREMIERE_TICKET_DEFAULT_NGN",
        "PREMIERE_TICKET_DEFAULT_HOURS",
        "BILLING_GRACE_DAYS",
        "ADS_PREROLL_EVERY_MINUTES",
        "PAYOUT_WITHHOLDING_PCT",  # only with PAYMENTS_PROVIDER=paystack
        "PAYOUT_RESERVE_PCT",
        "PAYOUT_RESERVE_DAYS",
        "PAYOUT_MINIMUM_NGN",
        "PAYOUT_ACCOUNT_HOLD_HOURS",
        "PAYOUTS_TWO_PERSON",
        "YOUTUBE_API_KEY",  # the search is off without it
        "YOUTUBE_DAILY_SEARCHES",
        "YOUTUBE_OWN_CHANNEL_IDS",
        "TAKEDOWN_CONTACT_NAME",
        "TAKEDOWN_CONTACT_EMAIL",
        "WATERMARK_RETENTION_DAYS",
        "FOOD_ENABLED",  # off by default (D-129)
        "CHOWDECK_MCP_URL",
        "CHOWDECK_CLIENT_ID",
        "VAPID_PUBLIC_KEY",  # web push stays off without them (D-145)
        "VAPID_PRIVATE_KEY",
        "VAPID_SUBJECT",
    }
    if name in optional:
        assert problems == []
    else:
        assert any(p.startswith(f"{name} ") for p in problems), problems


def test_paystack_settings_needed_once_paystack_is_chosen() -> None:
    values = {**COMPLETE, "PAYMENTS_PROVIDER": "paystack"}
    assert [p.split(" ")[0] for p in check_env.check("server", values, MANIFEST, None)] == [
        "PAYSTACK_SECRET_KEY",
        "PAYMENTS_RETURN_URL",
        "PAYOUT_WITHHOLDING_PCT",
    ]
    assert check_env.rule_problem("optional-number", "") is None
    assert check_env.rule_problem("optional-number", "15k") == "must be a number"
    assert check_env.rule_problem("optional-bool", "") is None
    assert check_env.rule_problem("optional-bool", "true") is None
    assert check_env.rule_problem("optional-bool", "yes") == 'must be "true" or "false"'


def test_groq_key_needed_once_groq_is_chosen() -> None:
    values = {**COMPLETE, "LLM_PROVIDER": "groq"}
    assert [p.split(" ")[0] for p in check_env.check("server", values, MANIFEST, None)] == [
        "GROQ_API_KEY"
    ]


@pytest.mark.parametrize(
    ("name", "value", "why"),
    [
        ("SECRET_KEY", "short", "32+"),
        ("SECRET_KEY", "x" * 40, "placeholder"),
        ("PUBLIC_API_URL", "http://api.afterglow.film", "https://"),
        ("PUBLIC_API_URL", "https://api.example.com", "placeholder"),
        ("LIVEKIT_URL", "https://x.livekit.cloud", "wss://"),
        ("DATA_ENCRYPTION_KEY", "not-base64-at-all", "32 bytes"),
        ("MEDIA_TOKEN_KEYS", "k1:short", "kid:secret"),
        ("DATABASE_URL", "postgresql://u:p@h/db", "postgresql+asyncpg"),
        (
            "DATABASE_URL",
            "postgresql+asyncpg://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db",
            "-pooler",
        ),
        ("EMAIL_PROVIDER", "smtp", '"brevo"'),
        ("LLM_PROVIDER", "standin", "one of"),
        ("EMAIL_FROM_ADDRESS", "films-at-afterglow", "email"),
        ("BREVO_API_KEY", "<your brevo key>", "placeholder"),
    ],
)
def test_malformed_values_are_named_without_showing_them(name: str, value: str, why: str) -> None:
    problems = check_env.check("server", {**COMPLETE, name: value}, MANIFEST, "production")
    assert len(problems) == 1 and problems[0].startswith(name) and why in problems[0]
    assert value not in problems[0]


def test_environment_and_buckets_match_the_target() -> None:
    staging = {**COMPLETE, "ENVIRONMENT": "staging"}
    problems = check_env.check("server", staging, MANIFEST, "staging")
    assert problems == [
        "S3_BUCKET_MEDIA must be a staging bucket (its name contains 'staging')",
        "SESSION_COOKIE_NAME must differ from production's in staging (ag_staging_session)",
    ]
    ok = {
        **staging,
        "S3_BUCKET_MEDIA": "afterglow-staging-media",
        "SESSION_COOKIE_NAME": "ag_staging_session",
    }
    assert check_env.check("server", ok, MANIFEST, "staging") == []
    assert check_env.check(
        "server", {**COMPLETE, "SESSION_COOKIE_NAME": "ag_staging_session"}, MANIFEST, "production"
    ) == ["SESSION_COOKIE_NAME must be ag_session in production"]
    assert check_env.check("server", ok, MANIFEST, "production")[0].startswith("ENVIRONMENT is")


def test_env_file_and_command_line(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    env_file = tmp_path / "production.env"
    env_file.write_text(
        "# written by the deploy workflow\n"
        + "\n".join(f"{k}={v}" for k, v in COMPLETE.items())
        + "\n"
    )
    assert check_env.main(["server", "--env", "production", "--env-file", str(env_file)]) == 0
    env_file.write_text("SECRET_KEY=short\n")
    assert check_env.main(["server", "--env", "production", "--env-file", str(env_file)]) == 1
    err = capsys.readouterr().err
    assert "SECRET_KEY must be 32+" in err and "short" not in err.replace("short)", "")
    with pytest.raises(ValueError, match="not KEY=value"):
        check_env.parse_env_file("JUST_A_NAME\n")


def test_every_manifest_entry_is_well_formed() -> None:
    names = {(v["name"], v["store"]) for v in MANIFEST["variables"]}
    assert len(names) == len(MANIFEST["variables"])
    for var in MANIFEST["variables"]:
        assert var["store"] in {"vercel", "github", "edge"}
        assert var["help"].strip()
        check_env.rule_problem(var["rule"], "")  # every rule is known
    github = {v["name"] for v in MANIFEST["variables"] if v["store"] == "github"}
    for group in MANIFEST["groups"].values():
        assert set(group) <= github
    # Every deployed-only check of the API's settings has its variable in the manifest.
    for field in ("secret_key", "turnstile_secret_key", "render_key", "media_token_keys"):
        assert field.upper() in MANIFEST["groups"]["server"]


def test_github_secrets_become_the_two_env_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json

    plain = {k: COMPLETE[k] for k in ("ENVIRONMENT", "S3_REGION", "COUNTRY_HEADER")}
    secret = {k: v for k, v in COMPLETE.items() if k not in plain}
    # Secrets of the GitHub environment that are not app settings must not reach the server.
    secret |= {"SSH_PRIVATE_KEY": "-----BEGIN KEY-----", "VERCEL_TOKEN": "vercel-token-0123"}
    monkeypatch.setenv("GITHUB_VARS", json.dumps(plain))
    monkeypatch.setenv("GITHUB_SECRETS", json.dumps(secret | {"github_token": "ghs_x"}))
    out = tmp_path / "out"
    assert (
        check_env.main(["server", "--env", "production", "--from-github", "--write-dir", str(out)])
        == 0
    )
    app = check_env.parse_env_file((out / "production.env").read_text())
    tunnel = check_env.parse_env_file((out / "production.tunnel.env").read_text())
    assert tunnel == {"TUNNEL_TOKEN": COMPLETE["TUNNEL_TOKEN"]}
    assert app == {k: v for k, v in COMPLETE.items() if k != "TUNNEL_TOKEN"}
    assert (out / "production.env").stat().st_mode & 0o777 == 0o600
    assert (out / "production.tunnel.env").stat().st_mode & 0o777 == 0o600


def test_nothing_is_written_when_a_setting_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json

    monkeypatch.setenv("GITHUB_VARS", "{}")
    monkeypatch.setenv(
        "GITHUB_SECRETS", json.dumps({k: v for k, v in COMPLETE.items() if k != "SECRET_KEY"})
    )
    out = tmp_path / "out"
    assert (
        check_env.main(["server", "--env", "production", "--from-github", "--write-dir", str(out)])
        == 1
    )
    assert not out.exists()


def test_a_line_break_cannot_smuggle_another_setting(tmp_path: Path) -> None:
    values = COMPLETE | {"BREVO_API_KEY": "xkeysib-abc\nENVIRONMENT=development"}
    with pytest.raises(SystemExit, match="BREVO_API_KEY holds a line break"):
        check_env.write_env_files(tmp_path, "production", values, MANIFEST)


def test_write_dir_needs_server_and_an_environment(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        check_env.main(["backup", "--write-dir", str(tmp_path)])


def test_optional_contact_and_keys() -> None:
    assert check_env.rule_problem("optional-email", "") is None
    assert check_env.rule_problem("optional-email", "notices@afterglow.example") is None
    assert check_env.rule_problem("optional-email", "not-an-address") == "must be an email address"
    assert check_env.rule_problem("optional-set", "") is None
    assert (
        check_env.rule_problem("optional-set", "<your-youtube-key>") == "still holds a placeholder"
    )

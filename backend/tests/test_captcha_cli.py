"""Turnstile verification (D-066) and the grant-role operator command."""

import asyncio
import json

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app import cli
from app.core.config import Settings, get_settings
from app.integrations.captcha import (
    SITEVERIFY_URL,
    DevelopmentCaptcha,
    Turnstile,
    captcha_from_settings,
)
from tests.conftest import PASSWORD, TEST_DATABASE_URL, Stack, make_settings, skip_waits


def turnstile(answer: dict[str, object] | Exception) -> tuple[Turnstile, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(200, json=answer)

    return Turnstile("secret-1", httpx.AsyncClient(transport=httpx.MockTransport(handler))), seen


async def test_turnstile_asks_cloudflare_with_the_secret_and_ip() -> None:
    check, seen = turnstile({"success": True})
    assert await check.verify("answer-1", "198.51.100.9") is True
    assert str(seen[0].url) == SITEVERIFY_URL
    form = dict(httpx.QueryParams(seen[0].content.decode()))
    assert form == {"secret": "secret-1", "response": "answer-1", "remoteip": "198.51.100.9"}


async def test_turnstile_failures_fail_closed() -> None:
    check, _ = turnstile({"success": False, "error-codes": ["invalid-input-response"]})
    assert await check.verify("bad", "198.51.100.9") is False
    check, seen = turnstile(httpx.ConnectError("down"))
    assert await check.verify("answer", "198.51.100.9") is False
    check, seen = turnstile({"success": True})
    assert await check.verify("", "198.51.100.9") is False
    assert seen == []


def test_captcha_provider_follows_the_secret() -> None:
    http = httpx.AsyncClient()
    assert isinstance(captcha_from_settings(make_settings(), http), DevelopmentCaptcha)
    with_key = make_settings(turnstile_secret_key="k")
    assert isinstance(captcha_from_settings(with_key, http), Turnstile)


@pytest.fixture
def settings() -> Settings:
    return make_settings(turnstile_secret_key="secret-1")


async def test_sign_in_challenge_goes_to_turnstile(stack: Stack) -> None:
    await stack.signup()
    verdicts = iter([False, True])
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(dict(httpx.QueryParams(request.content.decode()))["response"])
        return httpx.Response(200, content=json.dumps({"success": next(verdicts)}))

    stack.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    b = await stack.browser(ip="198.51.100.20")
    for _ in range(3):
        await b.post(
            "/api/v1/auth/login", json={"email": "ada@example.com", "password": "nope1234"}
        )
        await skip_waits()
    body = {"email": "ada@example.com", "password": PASSWORD, "challenge": "tok-1"}
    r = await b.post("/api/v1/auth/login", json=body)
    assert r.status_code == 403 and r.json()["error"]["code"] == "CHALLENGE_FAILED"
    r = await b.post("/api/v1/auth/login", json={**body, "challenge": "tok-2"})
    assert r.status_code == 200
    assert seen == ["tok-1", "tok-2"]


async def test_grant_role_command(stack: Stack, monkeypatch: pytest.MonkeyPatch) -> None:
    b = await stack.signup()
    monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    get_settings.cache_clear()
    try:
        run = cli.main
        assert await asyncio.to_thread(run, ["grant-role", "ada@example.com", "admin"]) == 0
        assert await asyncio.to_thread(run, ["grant-role", "ada@example.com", "admin"]) == 0
        assert await asyncio.to_thread(run, ["grant-role", "ghost@example.com", "admin"]) == 1
        with pytest.raises(SystemExit):
            run(["grant-role", "ada@example.com", "director"])
    finally:
        get_settings.cache_clear()
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        roles = (await conn.execute(text("SELECT role FROM user_roles"))).scalars().all()
        audit = (
            await conn.execute(
                text("SELECT count(*) FROM audit_logs WHERE action = 'roles.granted_cli'")
            )
        ).scalar_one()
    await engine.dispose()
    assert roles == ["admin"] and audit == 1
    # New rights, new sign-in.
    assert (await b.get("/api/v1/auth/session")).json()["user"] is None


async def test_create_test_user_command(stack: Stack, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import totp

    secret = totp.new_secret()
    monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    get_settings.cache_clear()
    try:
        run = cli.main
        args = ["create-test-user", "Staff@Example.com", "--password", PASSWORD, "--name", "Sam"]
        made = [*args, "--role", "editor", "--role", "admin", "--totp-secret", secret]
        assert await asyncio.to_thread(run, made) == 0
        # The same address twice, a weak password or a malformed secret: refused, nothing made.
        assert await asyncio.to_thread(run, args) == 1
        weak = ["create-test-user", "v@example.com", "--password", "short"]
        assert await asyncio.to_thread(run, weak) == 1
        bad = ["create-test-user", "w@example.com", "--password", PASSWORD, "--totp-secret", "1!"]
        assert await asyncio.to_thread(run, bad) == 1
        with pytest.raises(SystemExit):
            run(["create-test-user", "x@example.com", "--password", PASSWORD, "--role", "boss"])
        viewer = ["create-test-user", "viewer@example.com", "--password", PASSWORD]
        assert await asyncio.to_thread(run, viewer) == 0
        # Production refuses before touching the database.
        monkeypatch.setenv("ENVIRONMENT", "production")
        monkeypatch.setenv("SECRET_KEY", "k" * 48)
        monkeypatch.setenv("DATA_ENCRYPTION_KEY", "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=")
        monkeypatch.setenv("TURNSTILE_SECRET_KEY", "t")
        monkeypatch.setenv("RENDER_KEY", "r" * 40)
        monkeypatch.setenv("S3_ACCESS_KEY", "r2-access-key-id")
        monkeypatch.setenv("S3_SECRET_KEY", "r2-secret-access-key")
        monkeypatch.setenv("MEDIA_TOKEN_KEYS", "k1:" + "m" * 48)
        monkeypatch.setenv("LIVEKIT_API_KEY", "APIlivekitkey")
        monkeypatch.setenv("LIVEKIT_API_SECRET", "l" * 40)
        get_settings.cache_clear()
        prod = ["create-test-user", "p@example.com", "--password", PASSWORD]
        assert await asyncio.to_thread(run, prod) == 1
        # Nor are deployed buckets made from here (they are made in the dashboard).
        assert await asyncio.to_thread(run, ["storage-buckets"]) == 1
    finally:
        get_settings.cache_clear()

    # Signs in like any verified account (no email involved), with one profile, and two-step
    # sign-in already on with the given secret.
    b = await stack.browser()
    r = await b.post(
        "/api/v1/auth/login", json={"email": "staff@example.com", "password": PASSWORD}
    )
    assert r.status_code == 200, r.text
    session = r.json()
    assert session["user"]["email_verified"] and session["profiles_count"] == 1
    assert session["profile"]["onboarded"]
    me = (await b.get("/api/v1/studio/me")).json()
    assert sorted(me["roles"]) == ["admin", "editor"] and me["mfa_enabled"]
    import time

    r = await b.post("/api/v1/auth/mfa/verify", json={"code": totp.code_at(secret, time.time())})
    assert r.status_code == 204, r.text
    assert (await b.get("/api/v1/studio/me")).json()["mfa_fresh"]
    plain = await stack.browser(ip="203.0.113.8")
    r = await plain.post(
        "/api/v1/auth/login", json={"email": "viewer@example.com", "password": PASSWORD}
    )
    assert r.status_code == 200 and r.json()["user"]["email_verified"]
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        audit = (
            await conn.execute(
                text("SELECT count(*) FROM audit_logs WHERE action = 'user.created_for_tests_cli'")
            )
        ).scalar_one()
        made_prod = (
            await conn.execute(text("SELECT count(*) FROM users WHERE email = 'p@example.com'"))
        ).scalar_one()
    await engine.dispose()
    assert audit == 2 and made_prod == 0
    assert stack.outbox == []

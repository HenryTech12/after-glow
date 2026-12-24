"""Contract tests for /api/v1/auth: the same shapes and codes as the web app's mock (D-028)."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from tests.conftest import PASSWORD, TEST_DATABASE_URL, Stack

A = "/api/v1/auth"


def code(r: object) -> str:
    return r.json()["error"]["code"]  # type: ignore[attr-defined, no-any-return]


async def test_session_is_empty_for_a_guest(stack: Stack) -> None:
    b = await stack.browser()
    r = await b.get(f"{A}/session")
    assert r.status_code == 200
    assert r.json() == {"user": None, "profile": None, "profiles_count": 0}
    assert "x-csrf-token" not in r.headers


async def test_signup_signs_in_with_one_profile_and_queues_verification(stack: Stack) -> None:
    b = await stack.signup("Ada@Example.com ", "Ada Obi")
    r = await b.get(f"{A}/session")
    body = r.json()
    assert body["user"]["email"] == "ada@example.com"
    assert body["user"]["email_verified"] is False
    assert body["user"]["providers"] == ["password"]
    # One profile, chosen automatically: nobody to ask "Who's watching?".
    assert body["profiles_count"] == 1
    assert body["profile"]["name"] == "Ada Obi"
    assert body["profile"]["data_mode"] == "auto"
    payload, queue = stack.outbox[-1]
    assert payload["template"] == "verify_email" and queue == "email_security"
    assert payload["context"]["link"].startswith("http://localhost:3000/verify?token=")


async def test_session_cookie_is_http_only_and_lax(stack: Stack) -> None:
    b = await stack.browser()
    r = await b.post(
        f"{A}/signup", json={"email": "c@example.com", "password": PASSWORD, "display_name": "C"}
    )
    cookie = r.headers["set-cookie"].lower()
    assert "ag_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert r.headers["x-csrf-token"]


async def test_signup_rejects_taken_email_and_weak_password(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser()
    r = await b.post(
        f"{A}/signup", json={"email": "ADA@example.com", "password": PASSWORD, "display_name": "X"}
    )
    assert r.status_code == 409 and code(r) == "EMAIL_TAKEN"
    for password, message in (
        ("short1", "Use at least 8 characters."),
        ("onlyletters", "Use letters and at least one number."),
        ("a1" * 65, "Use at most 128 characters."),
    ):
        r = await b.post(
            f"{A}/signup",
            json={"email": "n@example.com", "password": password, "display_name": "N"},
        )
        assert r.status_code == 422
        err = r.json()["error"]
        assert err["code"] == "VALIDATION_ERROR" and err["message"] == message
        assert err["details"][0]["loc"] == ["body", "password"]


async def test_login_success_and_wrong_password(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser()
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": "wrong-pass1"})
    assert r.status_code == 401 and code(r) == "INVALID_CREDENTIALS"
    r = await b.post(f"{A}/login", json={"email": "nobody@example.com", "password": PASSWORD})
    assert r.status_code == 401 and code(r) == "INVALID_CREDENTIALS"
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200 and r.json()["user"]["email"] == "ada@example.com"


async def test_login_locks_after_five_failures_and_reset_lifts_it(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser()
    for _ in range(5):
        r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": "nope12345"})
        assert r.status_code == 401
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 429 and code(r) == "RATE_LIMITED"
    assert r.json()["error"]["message"] == (
        "Too many attempts. Wait 15 minutes or reset your password."
    )
    assert int(r.headers["retry-after"]) > 0
    await b.post(f"{A}/password/forgot", json={"email": "ada@example.com"})
    r = await b.post(
        f"{A}/password/reset",
        json={"token": stack.link("password_reset"), "password": "fresh2025x"},
    )
    assert r.status_code == 204
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": "fresh2025x"})
    assert r.status_code == 200


async def test_csrf_token_is_required_for_changes_under_a_session(stack: Stack) -> None:
    b = await stack.signup()
    b.send_csrf = False
    r = await b.post(f"{A}/logout")
    assert r.status_code == 403 and code(r) == "CSRF_FAILED"
    r = await b.post(f"{A}/logout", headers={"x-csrf-token": "forged"})
    assert r.status_code == 403
    b.send_csrf = True
    r = await b.post(f"{A}/logout")
    assert r.status_code == 204
    assert (await b.get(f"{A}/session")).json()["user"] is None


async def test_csrf_token_of_one_session_fails_on_another(stack: Stack) -> None:
    ada = await stack.signup()
    bola = await stack.signup("bola@example.com", "Bola")
    r = await bola.post(f"{A}/logout", headers={"x-csrf-token": ada.csrf or ""})
    assert r.status_code == 403


async def test_verify_email_once(stack: Stack) -> None:
    b = await stack.signup()
    token = stack.link("verify_email")
    r = await b.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 200 and r.json()["user"]["email_verified"] is True
    r = await b.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"


async def test_verify_link_works_signed_out_and_expires(stack: Stack) -> None:
    await stack.signup()
    token = stack.link("verify_email")
    other = await stack.browser()
    r = await other.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 200 and r.json()["user"] is None
    # An expired link fails like a used one.
    b = await stack.signup("late@example.com", "Late")
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE email_tokens SET expires_at = now() - interval '1 minute'"))
    await engine.dispose()
    r = await b.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"


async def test_resend_verification_needs_a_session_and_is_limited(stack: Stack) -> None:
    guest = await stack.browser()
    assert (await guest.post(f"{A}/verify/resend")).status_code == 401
    b = await stack.signup()
    first = stack.link("verify_email")
    assert (await b.post(f"{A}/verify/resend")).status_code == 204
    # A new link replaces the old one.
    assert stack.link("verify_email") != first
    r = await b.post(f"{A}/verify", json={"token": first})
    assert r.status_code == 400
    for _ in range(2):
        assert (await b.post(f"{A}/verify/resend")).status_code == 204
    r = await b.post(f"{A}/verify/resend")
    assert r.status_code == 429


async def test_forgot_password_never_reveals_accounts(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser()
    r1 = await b.post(f"{A}/password/forgot", json={"email": "ada@example.com"})
    r2 = await b.post(f"{A}/password/forgot", json={"email": "ghost@example.com"})
    assert r1.status_code == r2.status_code == 204
    assert [p["template"] for p, _ in stack.outbox].count("password_reset") == 1


async def test_reset_signs_out_every_device(stack: Stack) -> None:
    phone = await stack.signup()
    await phone.post(f"{A}/password/forgot", json={"email": "ada@example.com"})
    laptop = await stack.browser()
    r = await laptop.post(
        f"{A}/password/reset", json={"token": stack.link("password_reset"), "password": "brand2new"}
    )
    assert r.status_code == 204
    assert (await phone.get(f"{A}/session")).json()["user"] is None
    r = await laptop.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 401


async def test_change_password_keeps_this_device_only(stack: Stack) -> None:
    phone = await stack.signup()
    laptop = await stack.browser("Mozilla/5.0 (Windows NT 10.0) Firefox/133")
    await laptop.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    r = await phone.post(f"{A}/password/change", json={"current": "wrong", "password": "next2025a"})
    assert r.status_code == 400 and r.json()["error"]["details"][0]["loc"] == ["body", "current"]
    r = await phone.post(
        f"{A}/password/change", json={"current": PASSWORD, "password": "next2025a"}
    )
    assert r.status_code == 204
    assert (await phone.get(f"{A}/session")).json()["user"] is not None
    assert (await laptop.get(f"{A}/session")).json()["user"] is None


async def test_sessions_list_and_revoke_all(stack: Stack) -> None:
    phone = await stack.signup()
    laptop = await stack.browser("Mozilla/5.0 (Windows NT 10.0) Firefox/133")
    await laptop.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    r = await phone.get(f"{A}/sessions")
    items = r.json()["items"]
    assert sorted(i["label"] for i in items) == ["Chrome on Android", "Firefox on Windows"]
    assert [i["current"] for i in items].count(True) == 1
    assert (await phone.post(f"{A}/sessions/revoke-all")).status_code == 204
    assert (await phone.get(f"{A}/session")).json()["user"] is None
    assert (await laptop.get(f"{A}/session")).json()["user"] is None
    guest = await stack.browser()
    assert (await guest.get(f"{A}/sessions")).status_code == 401


async def test_signing_in_again_replaces_the_device_session(stack: Stack) -> None:
    b = await stack.signup()
    await b.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert len((await b.get(f"{A}/sessions")).json()["items"]) == 1


async def test_expired_session_is_signed_out(stack: Stack) -> None:
    b = await stack.signup()
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE sessions SET expires_at = :t"), {"t": datetime.now(UTC) - timedelta(1)}
        )
    await engine.dispose()
    assert (await b.get(f"{A}/session")).json()["user"] is None


async def test_auth_ip_rate_limit(stack: Stack) -> None:
    b = await stack.browser()
    statuses = [
        (await b.post(f"{A}/password/forgot", json={"email": f"u{i}@example.com"})).status_code
        for i in range(12)
    ]
    assert statuses[:10] == [204] * 10 and statuses[10] == 429


async def test_google_start_is_unavailable_without_keys(stack: Stack) -> None:
    b = await stack.browser()
    r = await b.get(f"{A}/google/start")
    assert r.status_code == 503 and code(r) == "GOOGLE_NOT_CONFIGURED"

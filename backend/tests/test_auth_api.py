"""Contract tests for /api/v1/auth: the same shapes and codes as the web app's mock (D-028)."""

from datetime import datetime

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.modules.auth.router import LOGIN_EMAIL, LOGIN_IP
from tests.conftest import PASSWORD, TEST_DATABASE_URL, Browser, Stack, skip_waits, sql

A = "/api/v1/auth"


def code(r: object) -> str:
    return r.json()["error"]["code"]  # type: ignore[attr-defined, no-any-return]


async def test_session_is_empty_for_a_guest(stack: Stack) -> None:
    b = await stack.browser()
    r = await b.get(f"{A}/session")
    assert r.status_code == 200
    assert r.json() == {"user": None, "profile": None, "profiles_count": 0}
    assert "x-csrf-token" not in r.headers


async def test_signup_link_creates_the_account_and_signs_in(stack: Stack) -> None:
    b = await stack.browser()
    r = await b.post(
        f"{A}/signup",
        json={
            "email": "Ada@Example.com ",
            "password": PASSWORD,
            "display_name": "Ada Obi",
            "next": "/parties",
        },
    )
    assert r.status_code == 202
    assert r.json() == {"status": "check_email", "email": "ada@example.com"}
    # Nothing exists, and nobody is signed in, until the link is opened.
    assert "set-cookie" not in r.headers
    assert (await b.get(f"{A}/session")).json()["user"] is None
    payload, queue = stack.outbox[-1]
    assert payload["template"] == "verify_email" and queue == "email_security"
    link = payload["context"]["link"]
    assert link.startswith("http://localhost:3000/verify?token=")
    assert link.endswith("&next=/parties")
    r = await b.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["email"] == "ada@example.com"
    assert body["user"]["email_verified"] is True
    assert body["user"]["providers"] == ["password"]
    # One profile, chosen automatically: nobody to ask "Who's watching?".
    assert body["profiles_count"] == 1
    assert body["profile"]["name"] == "Ada Obi"
    assert body["profile"]["data_mode"] == "auto"
    # The link works once.
    r = await b.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"


async def test_session_cookie_is_http_only_and_lax(stack: Stack) -> None:
    b = await stack.browser()
    await b.post(
        f"{A}/signup", json={"email": "c@example.com", "password": PASSWORD, "display_name": "C"}
    )
    r = await b.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    cookie = r.headers["set-cookie"].lower()
    assert "ag_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert "max-age=2592000" in cookie
    assert r.headers["x-csrf-token"]


async def test_signup_with_a_taken_email_looks_the_same_and_tells_the_owner(
    stack: Stack,
) -> None:
    await stack.signup()
    stack.outbox.clear()
    b = await stack.browser()
    taken = await b.post(
        f"{A}/signup", json={"email": "ADA@example.com", "password": PASSWORD, "display_name": "X"}
    )
    fresh = await b.post(
        f"{A}/signup", json={"email": "new@example.com", "password": PASSWORD, "display_name": "N"}
    )
    assert taken.status_code == fresh.status_code == 202
    assert taken.json() == {"status": "check_email", "email": "ada@example.com"}
    assert fresh.json() == {"status": "check_email", "email": "new@example.com"}
    assert set(taken.headers) == set(fresh.headers)
    sent = {p["to"]: p for p, _ in stack.outbox}
    # The owner hears about it (and is pointed to sign-in); no account or link is made.
    assert sent["ada@example.com"]["template"] == "signup_existing"
    assert sent["ada@example.com"]["context"]["link"] == "http://localhost:3000/login"
    assert sent["ada@example.com"]["context"]["name"] == "Ada"
    assert sent["new@example.com"]["template"] == "verify_email"


async def test_signup_link_for_an_address_taken_meanwhile_is_refused(stack: Stack) -> None:
    b = await stack.browser()
    await b.post(
        f"{A}/signup", json={"email": "ada@example.com", "password": PASSWORD, "display_name": "A"}
    )
    token = stack.link("verify_email")
    await stack.signup()  # a second sign-up for the address completes first
    r = await b.post(f"{A}/verify", json={"token": token})
    assert r.status_code in (400, 409)


async def test_signup_validation_and_per_email_limit(stack: Stack) -> None:
    b = await stack.browser()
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
    for _ in range(4):
        r = await b.post(
            f"{A}/signup",
            json={"email": "n@example.com", "password": PASSWORD, "display_name": "N"},
        )
        assert r.status_code == 202
    # Three emails an hour to one address, then the same answer without an email.
    assert [p["to"] for p, _ in stack.outbox].count("n@example.com") == 3


async def test_signup_link_returns_only_to_our_own_site(stack: Stack) -> None:
    b = await stack.browser()
    await b.post(
        f"{A}/signup",
        json={
            "email": "n@example.com",
            "password": PASSWORD,
            "display_name": "N",
            "next": "//evil.example/x",
        },
    )
    assert stack.outbox[-1][0]["context"]["link"].endswith("&next=/home")


async def test_login_success_and_wrong_password(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser()
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": "wrong-pass1"})
    assert r.status_code == 401 and code(r) == "INVALID_CREDENTIALS"
    assert r.json()["error"]["details"] == {"challenge_required": False}
    r = await b.post(f"{A}/login", json={"email": "nobody@example.com", "password": PASSWORD})
    assert r.status_code == 401 and code(r) == "INVALID_CREDENTIALS"
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200 and r.json()["user"]["email"] == "ada@example.com"


async def fail(b: Browser, times: int, email: str = "ada@example.com", **extra: str) -> list[int]:
    statuses = []
    for _ in range(times):
        r = await b.post(f"{A}/login", json={"email": email, "password": "nope12345", **extra})
        statuses.append(r.status_code)
        await skip_waits()
    return statuses


async def test_failures_slow_down_and_ask_for_a_challenge_but_never_lock(stack: Stack) -> None:
    await stack.signup()
    attacker = await stack.browser(ip="198.51.100.9")
    assert await fail(attacker, 3) == [401, 401, 401]
    # From the third failure on, a human check is needed.
    r = await attacker.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 403 and code(r) == "CHALLENGE_REQUIRED"
    # Then each failure costs a wait that doubles: 1, 2, 4... seconds.
    r = await attacker.post(
        f"{A}/login", json={"email": "ada@example.com", "password": "nope12345", "challenge": "x"}
    )
    assert r.status_code == 401 and r.json()["error"]["details"] == {"challenge_required": True}
    r = await attacker.post(
        f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD, "challenge": "x"}
    )
    assert r.status_code == 429 and code(r) == "RATE_LIMITED"
    assert r.headers["retry-after"] == "1"
    assert r.json()["error"]["message"] == "Too many tries. Wait 1 second, then try again."
    # However many failures an attacker piles up...
    await skip_waits()
    assert set(await fail(attacker, 20, challenge="x")) == {401}
    # ...the owner, elsewhere, waits at most 30 seconds and passes the check: no lockout.
    await attacker.post(
        f"{A}/login", json={"email": "ada@example.com", "password": "nope12345", "challenge": "x"}
    )
    owner = await stack.browser(ip="192.0.2.44")
    r = await owner.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 429 and int(r.headers["retry-after"]) <= 30
    await skip_waits()
    r = await owner.post(
        f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD, "challenge": "x"}
    )
    assert r.status_code == 200
    # Success resets the address's count.
    await owner.post(f"{A}/logout")
    r = await owner.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200


async def test_an_ip_guessing_many_addresses_is_challenged(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser(ip="198.51.100.10")
    # Many people share one carrier-grade NAT address: a few typos there challenge no one.
    for i in range(9):
        await fail(b, 1, email=f"user{i}@example.com")
    r = await b.post(f"{A}/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200
    await b.post(f"{A}/logout")
    # From the tenth failure from that IP, any sign-in from it needs the check.
    assert await fail(b, 1, email="user9@example.com") == [401]
    r = await b.post(f"{A}/login", json={"email": "other@example.com", "password": PASSWORD})
    assert r.status_code == 403 and code(r) == "CHALLENGE_REQUIRED"


async def test_reset_lifts_the_slowdown(stack: Stack) -> None:
    await stack.signup()
    b = await stack.browser(ip="198.51.100.11")
    await fail(b, 5, challenge="x")
    await b.post(f"{A}/password/forgot", json={"email": "ada@example.com"})
    r = await b.post(
        f"{A}/password/reset",
        json={"token": stack.link("password_reset"), "password": "fresh2025x"},
    )
    assert r.status_code == 204
    other = await stack.browser(ip="192.0.2.45")
    r = await other.post(f"{A}/login", json={"email": "ada@example.com", "password": "fresh2025x"})
    assert r.status_code == 200


def test_backoff_schedule() -> None:
    assert [LOGIN_EMAIL.delay(n) for n in range(1, 11)] == [0, 0, 0, 1, 2, 4, 8, 16, 30, 30]
    assert LOGIN_IP.delay(10) == 0 and LOGIN_IP.delay(11) == 1 and LOGIN_IP.delay(50) == 60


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


async def unverified(stack: Stack) -> Browser:
    """An account whose address is not confirmed (accounts from before sign-up links, D-066)."""
    b = await stack.signup()
    await sql("UPDATE users SET email_verified_at = NULL")
    return b


async def test_verify_email_once(stack: Stack) -> None:
    b = await unverified(stack)
    assert (await b.post(f"{A}/verify/resend")).status_code == 204
    token = stack.link("verify_email")
    r = await b.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 200 and r.json()["user"]["email_verified"] is True
    r = await b.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"


async def test_verify_link_works_signed_out_and_expires(stack: Stack) -> None:
    b = await unverified(stack)
    await b.post(f"{A}/verify/resend")
    token = stack.link("verify_email")
    other = await stack.browser()
    r = await other.post(f"{A}/verify", json={"token": token})
    assert r.status_code == 200 and r.json()["user"] is None
    # An expired link fails like a used one (sign-up links too).
    await sql("UPDATE users SET email_verified_at = NULL")
    await b.post(f"{A}/verify/resend")
    await sql("UPDATE email_tokens SET expires_at = now() - interval '1 minute'")
    r = await b.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"
    await other.post(
        f"{A}/signup", json={"email": "late@example.com", "password": PASSWORD, "display_name": "L"}
    )
    await sql("UPDATE signup_requests SET expires_at = now() - interval '1 minute'")
    r = await other.post(f"{A}/verify", json={"token": stack.link("verify_email")})
    assert r.status_code == 400 and code(r) == "TOKEN_INVALID"


async def test_resend_verification_needs_a_session_and_is_limited(stack: Stack) -> None:
    guest = await stack.browser()
    assert (await guest.post(f"{A}/verify/resend")).status_code == 401
    b = await unverified(stack)
    assert (await b.post(f"{A}/verify/resend")).status_code == 204
    first = stack.link("verify_email")
    assert (await b.post(f"{A}/verify/resend")).status_code == 204
    # A new link replaces the old one.
    assert stack.link("verify_email") != first
    r = await b.post(f"{A}/verify", json={"token": first})
    assert r.status_code == 400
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


async def test_tokens_rotate_on_login_and_password_change(stack: Stack) -> None:
    phone = await stack.signup()
    first = phone.http.cookies["ag_session"]
    old_csrf = phone.csrf
    await phone.post(f"{A}/password/change", json={"current": PASSWORD, "password": "next2025a"})
    second = phone.http.cookies["ag_session"]
    assert second != first and phone.csrf != old_csrf
    # The old token is dead.
    stale = await stack.browser()
    stale.http.cookies.set("ag_session", first)
    assert (await stale.get(f"{A}/session")).json()["user"] is None
    await phone.post(f"{A}/login", json={"email": "ada@example.com", "password": "next2025a"})
    assert phone.http.cookies["ag_session"] not in (first, second)
    stale.http.cookies.set("ag_session", second)
    assert (await stale.get(f"{A}/session")).json()["user"] is None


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


async def test_sessions_end_after_30_days_or_14_idle(stack: Stack) -> None:
    b = await stack.signup()
    # In use every day, it still ends 30 days after sign-in: use does not extend it.
    await sql("UPDATE sessions SET last_seen_at = now() - interval '2 hours'")
    assert (await b.get(f"{A}/session")).json()["user"] is not None
    await sql(
        "UPDATE sessions SET created_at = now() - interval '30 days', "
        "expires_at = now() - interval '1 second', last_seen_at = now()"
    )
    assert (await b.get(f"{A}/session")).json()["user"] is None
    b = await stack.signup("bola@example.com", "Bola")
    await sql("UPDATE sessions SET last_seen_at = now() - interval '13 days 23 hours'")
    assert (await b.get(f"{A}/session")).json()["user"] is not None
    # Seen just now, so idle time restarts; then 14 days unused ends it.
    await sql("UPDATE sessions SET last_seen_at = now() - interval '14 days 1 minute'")
    assert (await b.get(f"{A}/session")).json()["user"] is None


async def test_use_does_not_extend_the_absolute_end(stack: Stack) -> None:
    b = await stack.signup()
    await sql("UPDATE sessions SET last_seen_at = now() - interval '2 hours'")
    before = await stack_session_end()
    await b.get(f"{A}/session")
    assert await stack_session_end() == before


async def stack_session_end() -> datetime:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        end = (await conn.execute(text("SELECT expires_at FROM sessions"))).scalar_one()
    await engine.dispose()
    assert isinstance(end, datetime)
    return end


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

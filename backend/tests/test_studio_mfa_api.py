"""Studio roles and two-step sign-in: staff roles need a fresh TOTP check (spec 13)."""

import time

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import totp
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant

S = "/api/v1/studio"
M = "/api/v1/auth/mfa"


async def enable_mfa(b: Browser) -> str:
    setup = (await b.post(f"{M}/totp/setup")).json()
    assert setup["otpauth_uri"].startswith("otpauth://totp/")
    r = await b.post(f"{M}/totp/enable", json={"code": totp.code_at(setup["secret"], time.time())})
    assert r.status_code == 204, r.text
    return str(setup["secret"])


async def admin(stack: Stack) -> tuple[Browser, str]:
    b = await stack.signup("root@example.com", "Root")
    await grant("root@example.com", "admin")
    return b, await enable_mfa(b)


async def test_studio_me_lists_roles(stack: Stack) -> None:
    guest = await stack.browser()
    assert (await guest.get(f"{S}/me")).status_code == 401
    b = await stack.signup()
    assert (await b.get(f"{S}/me")).json() == {
        "roles": [],
        "mfa_enabled": False,
        "mfa_fresh": False,
    }


async def test_users_list_denied_without_a_role(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.get(f"{S}/users")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"
    await grant("ada@example.com", "editor")
    r = await b.get(f"{S}/users")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"


async def test_admin_needs_a_fresh_mfa_check(stack: Stack) -> None:
    b = await stack.signup("root@example.com", "Root")
    await grant("root@example.com", "admin")
    r = await b.get(f"{S}/users")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "MFA_REQUIRED"
    await enable_mfa(b)
    assert (await b.get(f"{S}/users")).status_code == 200
    # After MFA_MAX_AGE_HOURS the check must be repeated.
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE sessions SET mfa_verified_at = now() - interval '13 hours'")
        )
    await engine.dispose()
    assert (await b.get(f"{S}/users")).json()["error"]["code"] == "MFA_REQUIRED"
    assert (await b.get(f"{S}/me")).json()["mfa_fresh"] is False


async def test_mfa_codes_are_single_use_and_rate_limited(stack: Stack) -> None:
    b = await stack.signup()
    secret = await enable_mfa(b)
    used = totp.code_at(secret, time.time())
    r = await b.post(f"{M}/verify", json={"code": used})
    assert r.status_code == 422
    assert r.json()["error"]["details"][0]["loc"] == ["body", "code"]
    later = totp.code_at(secret, time.time() + 30)
    assert (await b.post(f"{M}/verify", json={"code": later})).status_code == 204
    # Five wrong codes are answered; the sixth is refused until the window ends.
    for _ in range(5):
        assert (await b.post(f"{M}/verify", json={"code": "000000"})).status_code == 422
    r = await b.post(f"{M}/verify", json={"code": "000000"})
    assert r.status_code == 429


async def test_mfa_setup_rules(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.post(f"{M}/totp/enable", json={"code": "123456"})
    assert r.json()["error"]["code"] == "MFA_SETUP_REQUIRED"
    r = await b.post(f"{M}/verify", json={"code": "123456"})
    assert r.json()["error"]["code"] == "MFA_NOT_ENABLED"
    secret = await enable_mfa(b)
    assert (await b.post(f"{M}/totp/setup")).json()["error"]["code"] == "MFA_ALREADY_ENABLED"
    r = await b.request(
        "DELETE", f"{M}/totp", json={"code": totp.code_at(secret, time.time() + 30)}
    )
    assert r.status_code == 204
    assert (await b.get(f"{S}/me")).json()["mfa_enabled"] is False


async def test_staff_cannot_turn_mfa_off(stack: Stack) -> None:
    b, secret = await admin(stack)
    r = await b.request(
        "DELETE", f"{M}/totp", json={"code": totp.code_at(secret, time.time() + 30)}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "MFA_REQUIRED_FOR_STAFF"


async def test_admin_lists_users_with_cursor(stack: Stack) -> None:
    b, _ = await admin(stack)
    for i in range(3):
        await stack.signup(f"u{i}@example.com", f"U{i}")
    first = (await b.get(f"{S}/users", params={"limit": 2})).json()
    assert len(first["items"]) == 2
    assert first["items"][0]["roles"] == ["admin"]
    rest = (await b.get(f"{S}/users", params={"limit": 2, "cursor": first["next_cursor"]})).json()
    assert len(rest["items"]) == 2
    assert rest["next_cursor"] is None
    emails = {u["email"] for u in first["items"] + rest["items"]}
    assert len(emails) == 4
    assert (await b.get(f"{S}/users", params={"cursor": "%%%"})).status_code == 400


async def test_admin_sets_roles_with_audit(stack: Stack) -> None:
    b, _ = await admin(stack)
    await stack.signup("ed@example.com", "Ed")
    users = (await b.get(f"{S}/users")).json()["items"]
    ed = next(u for u in users if u["email"] == "ed@example.com")
    root = next(u for u in users if u["email"] == "root@example.com")
    r = await b.put(f"{S}/users/{ed['id']}/roles", json={"roles": ["editor", "creator", "editor"]})
    assert r.status_code == 200
    assert r.json()["roles"] == ["creator", "editor"]
    r = await b.put(f"{S}/users/{ed['id']}/roles", json={"roles": ["director"]})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Unknown role."
    r = await b.put(f"{S}/users/{root['id']}/roles", json={"roles": ["editor"]})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "LAST_ADMIN"
    r = await b.put(f"{S}/users/00000000-0000-0000-0000-000000000000/roles", json={"roles": []})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "USER_NOT_FOUND"
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT action, details FROM audit_logs WHERE action = 'roles.set'")
            )
        ).all()
    await engine.dispose()
    assert len(rows) == 1
    assert rows[0][1] == {"before": [], "after": ["creator", "editor"]}


async def test_roles_change_denied_to_non_admins(stack: Stack) -> None:
    await admin(stack)
    ed = await stack.signup("ed@example.com", "Ed")
    await grant("ed@example.com", "editor", "moderator")
    await enable_mfa(ed)
    r = await ed.put(f"{S}/users/00000000-0000-0000-0000-000000000000/roles", json={"roles": []})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"

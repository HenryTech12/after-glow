"""Studio roles and two-step sign-in: staff roles need a fresh TOTP check (spec 13)."""

import time

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import totp
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant

S = "/api/v1/studio"
M = "/api/v1/auth/mfa"


async def enable_mfa_with_codes(b: Browser) -> tuple[str, list[str]]:
    setup = (await b.post(f"{M}/totp/setup")).json()
    assert setup["otpauth_uri"].startswith("otpauth://totp/")
    r = await b.post(f"{M}/totp/enable", json={"code": totp.code_at(setup["secret"], time.time())})
    assert r.status_code == 200, r.text
    return str(setup["secret"]), list(r.json()["backup_codes"])


async def enable_mfa(b: Browser) -> str:
    secret, _codes = await enable_mfa_with_codes(b)
    return secret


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
        "mfa_backup_codes_left": 0,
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


async def test_role_changes_rotate_sessions(stack: Stack) -> None:
    b, _ = await admin(stack)
    ed = await stack.signup("ed@example.com", "Ed")
    users = (await b.get(f"{S}/users")).json()["items"]
    ed_id = next(u["id"] for u in users if u["email"] == "ed@example.com")
    root_id = next(u["id"] for u in users if u["email"] == "root@example.com")
    # Ed's rights change: Ed signs in again (a new token).
    await b.put(f"{S}/users/{ed_id}/roles", json={"roles": ["creator"]})
    assert (await ed.get("/api/v1/auth/session")).json()["user"] is None
    # An admin changing their own roles stays signed in here, under a new token.
    before = b.http.cookies["ag_session"]
    r = await b.put(f"{S}/users/{root_id}/roles", json={"roles": ["admin", "moderator"]})
    assert r.status_code == 200
    assert b.http.cookies["ag_session"] != before
    assert (await b.get(f"{S}/users")).status_code == 200
    stale = await stack.browser()
    stale.http.cookies.set("ag_session", before)
    assert (await stale.get("/api/v1/auth/session")).json()["user"] is None
    # Saving the same roles changes nothing.
    same = b.http.cookies["ag_session"]
    await b.put(f"{S}/users/{root_id}/roles", json={"roles": ["moderator", "admin"]})
    assert b.http.cookies["ag_session"] == same


async def test_backup_codes_are_shown_once_and_work_once(stack: Stack) -> None:
    b = await stack.signup("root@example.com", "Root")
    await grant("root@example.com", "admin")
    secret, codes = await enable_mfa_with_codes(b)
    assert len(codes) == len(set(codes)) == 10
    assert all(len(c) == 9 and c[4] == "-" for c in codes)
    assert not set("01ILO") & set("".join(codes))
    assert (await b.get(f"{S}/me")).json()["mfa_backup_codes_left"] == 10
    # Stored only as HMACs.
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        stored = (await conn.execute(text("SELECT code_hash FROM mfa_backup_codes"))).all()
    await engine.dispose()
    assert len(stored) == 10 and all(codes[0].encode() not in bytes(r[0]) for r in stored)
    # A backup code stands in for the authenticator once (any case, dash optional).
    await stack_age_mfa()
    assert (await b.get(f"{S}/users")).json()["error"]["code"] == "MFA_REQUIRED"
    r = await b.post(f"{M}/verify", json={"code": codes[0].replace("-", "").lower()})
    assert r.status_code == 204
    assert (await b.get(f"{S}/users")).status_code == 200
    r = await b.post(f"{M}/verify", json={"code": codes[0]})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "That backup code is not right, or it was already used."
    assert (await b.get(f"{S}/me")).json()["mfa_backup_codes_left"] == 9
    # New codes need a fresh authenticator code, not a backup code; the old set stops working.
    r = await b.post(f"{M}/backup-codes", json={"code": codes[1]})
    assert r.status_code == 422
    r = await b.post(f"{M}/backup-codes", json={"code": "000000"})
    assert r.status_code == 422
    r = await b.post(f"{M}/backup-codes", json={"code": totp.code_at(secret, time.time() + 30)})
    assert r.status_code == 200
    fresh = r.json()["backup_codes"]
    assert len(fresh) == 10 and not set(fresh) & set(codes)
    assert (await b.post(f"{M}/verify", json={"code": codes[1]})).status_code == 422
    assert (await b.post(f"{M}/verify", json={"code": fresh[0]})).status_code == 204
    async with create_async_engine(TEST_DATABASE_URL).connect() as conn:
        actions = [
            row[0]
            for row in (
                await conn.execute(text("SELECT action FROM audit_logs ORDER BY created_at"))
            ).all()
        ]
    assert actions.count("mfa.backup_code_used") == 2
    assert "mfa.backup_codes_regenerated" in actions


async def test_backup_codes_need_two_step_on(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.post(f"{M}/backup-codes", json={"code": "123456"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "MFA_NOT_ENABLED"


async def test_two_step_check_rotates_the_session(stack: Stack) -> None:
    b = await stack.signup()
    before = b.http.cookies["ag_session"]
    secret = await enable_mfa(b)
    after_enable = b.http.cookies["ag_session"]
    assert after_enable != before
    await b.post(f"{M}/verify", json={"code": totp.code_at(secret, time.time() + 30)})
    assert b.http.cookies["ag_session"] not in (before, after_enable)
    assert (await b.get("/api/v1/auth/session")).json()["user"] is not None


async def stack_age_mfa() -> None:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE sessions SET mfa_verified_at = now() - interval '13 hours'")
        )
    await engine.dispose()


async def test_roles_change_denied_to_non_admins(stack: Stack) -> None:
    await admin(stack)
    ed = await stack.signup("ed@example.com", "Ed")
    await grant("ed@example.com", "editor", "moderator")
    await enable_mfa(ed)
    r = await ed.put(f"{S}/users/00000000-0000-0000-0000-000000000000/roles", json={"roles": []})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"

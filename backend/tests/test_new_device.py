"""The new-device sign-in email and "This wasn't me" (D-144)."""

from sqlalchemy import text

from tests.conftest import PASSWORD, Stack

LOGIN = "/api/v1/auth/login"


def device_emails(stack: Stack) -> list[dict]:  # type: ignore[type-arg]
    return [p for p, _ in stack.outbox if p["template"] == "new_device"]


async def test_only_a_browser_the_account_hasnt_used_gets_an_email(stack: Stack) -> None:
    home = await stack.signup()
    assert device_emails(stack) == []  # sign-up: the first browser is simply recognised
    await home.post("/api/v1/auth/logout")
    r = await home.post(LOGIN, json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200
    assert device_emails(stack) == []  # the same browser again
    phone = await stack.browser(user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605")
    r = await phone.post(LOGIN, json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200
    assert "ag_device" in r.headers.get("set-cookie", "")
    [mail] = device_emails(stack)
    assert mail["priority"] == "security" and mail.get("scope") is None
    assert "/account/not-me?token=" in mail["context"]["link"]
    assert mail["context"]["device"] and "UTC" in mail["context"]["when"]
    # Signing in on the phone again: known now.
    await phone.post("/api/v1/auth/logout")
    await phone.post(LOGIN, json={"email": "ada@example.com", "password": PASSWORD})
    assert len(device_emails(stack)) == 1
    async with stack.app.state.db.sessionmaker() as db:
        stored = list(await db.scalars(text("SELECT device_hash FROM known_devices")))
    assert len(stored) == 2 and all(len(h) == 32 for h in stored)


async def test_this_wasnt_me_signs_out_everywhere_and_sends_a_reset(stack: Stack) -> None:
    home = await stack.signup()
    thief = await stack.browser(user_agent="curl/8.0")
    await thief.post(LOGIN, json={"email": "ada@example.com", "password": PASSWORD})
    token = stack.link("new_device")
    assert (await thief.get("/api/v1/auth/session")).json().get("user") is not None
    mail_link = await stack.browser()
    r = await mail_link.post("/api/v1/auth/not-me", json={"token": token})
    assert r.status_code == 200 and r.json() == {"signed_out": True, "reset_sent": True}
    assert (await thief.get("/api/v1/auth/session")).json().get("user") is None
    assert (await home.get("/api/v1/auth/session")).json().get("user") is None
    assert any(p["template"] == "password_reset" for p, _ in stack.outbox)
    async with stack.app.state.db.sessionmaker() as db:
        devices = await db.scalar(text("SELECT count(*) FROM known_devices"))
        audit = await db.scalar(
            text("SELECT count(*) FROM audit_logs WHERE action='account.not_me'")
        )
    assert devices == 0 and audit == 1
    # The link works once.
    again = await mail_link.post("/api/v1/auth/not-me", json={"token": token})
    assert again.status_code == 400 and again.json()["error"]["code"] == "TOKEN_INVALID"


async def test_a_second_new_device_doesnt_cancel_the_first_link(stack: Stack) -> None:
    await stack.signup()
    for agent in ("curl/8.0", "Wget/1.21"):
        b = await stack.browser(user_agent=agent)
        await b.post(LOGIN, json={"email": "ada@example.com", "password": PASSWORD})
    first, second = (p["context"]["link"].split("token=")[1] for p in device_emails(stack))
    web = await stack.browser()
    assert (await web.post("/api/v1/auth/not-me", json={"token": first})).status_code == 200
    # Everything was revoked, and the other links with it.
    assert (await web.post("/api/v1/auth/not-me", json={"token": second})).status_code == 400

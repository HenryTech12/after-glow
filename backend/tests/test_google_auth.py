"""Google sign-in: state and nonce bound to the browser, ID token claims checked."""

import base64
import json
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.core.config import Settings
from tests.conftest import Browser, Stack, make_settings, sql

G = "/api/v1/auth/google"


@pytest.fixture
def settings() -> Settings:
    return make_settings(google_client_id="client-123", google_client_secret="shh")


def id_token(claims: dict[str, Any]) -> str:
    part = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    return f"e30.{part}.sig"


def google(stack: Stack, **overrides: Any) -> list[httpx.Request]:
    """Stands in for Google's token endpoint; the nonce comes from the authorize request."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        claims = {
            "iss": "https://accounts.google.com",
            "aud": "client-123",
            "exp": time.time() + 600,
            "sub": "google-sub-1",
            "email": "Ngozi@Example.com",
            "email_verified": True,
            "name": "Ngozi",
            "nonce": stack.app.state.test_nonce,
        }
        claims.update(overrides)
        return httpx.Response(200, json={"id_token": id_token(claims)})

    stack.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return seen


async def start(stack: Stack, b: Browser, next_path: str = "/parties") -> str:
    r = await b.get(f"{G}/start", params={"next": next_path})
    assert r.status_code == 302
    query = parse_qs(urlparse(r.headers["location"]).query)
    assert query["code_challenge_method"] == ["S256"]
    assert query["redirect_uri"] == ["http://localhost:8000/api/v1/auth/google/callback"]
    stack.app.state.test_nonce = query["nonce"][0]
    return str(query["state"][0])


async def test_google_sign_up_then_sign_in(stack: Stack) -> None:
    seen = google(stack)
    b = await stack.browser()
    state = await start(stack, b)
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.status_code == 302
    assert r.headers["location"] == "http://localhost:3000/parties"
    form = parse_qs(seen[0].content.decode())
    assert form["code_verifier"][0]
    session = (await b.get("/api/v1/auth/session")).json()
    assert session["user"]["email"] == "ngozi@example.com"
    assert session["user"]["providers"] == ["google"]
    assert session["user"]["email_verified"] is True
    assert session["profiles_count"] == 1
    # Google-only accounts have no password to change.
    r = await b.post("/api/v1/auth/password/change", json={"current": "x", "password": "abc12345"})
    assert r.json()["error"]["code"] == "NO_PASSWORD"
    # Signing in again finds the same account.
    other = await stack.browser()
    state = await start(stack, other)
    await other.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert (await other.get("/api/v1/auth/session")).json()["user"]["id"] == session["user"]["id"]


async def test_google_links_an_existing_password_account(stack: Stack) -> None:
    await stack.signup("ngozi@example.com", "Ngozi")
    google(stack)
    b = await stack.browser()
    state = await start(stack, b)
    await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    user = (await b.get("/api/v1/auth/session")).json()["user"]
    assert user["providers"] == ["password", "google"]


@pytest.mark.parametrize(
    "claims",
    [
        {"aud": "someone-else"},
        {"iss": "https://evil.example"},
        {"exp": time.time() - 10},
        {"nonce": "replayed"},
        {"email_verified": False},
    ],
)
async def test_google_rejects_bad_tokens(stack: Stack, claims: dict[str, Any]) -> None:
    google(stack, **claims)
    b = await stack.browser()
    state = await start(stack, b)
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"] == "http://localhost:3000/login?error=google"
    assert (await b.get("/api/v1/auth/session")).json()["user"] is None


async def test_google_state_is_bound_to_the_browser_and_single_use(stack: Stack) -> None:
    google(stack)
    b = await stack.browser()
    state = await start(stack, b)
    attacker = await stack.browser()
    r = await attacker.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"].endswith("/login?error=google")
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"].endswith("/parties")
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"].endswith("/login?error=google")


@pytest.mark.parametrize("target", ["https://evil.example", "//evil.example", "/\\evil", None])
async def test_google_next_is_never_an_open_redirect(stack: Stack, target: str | None) -> None:
    google(stack)
    b = await stack.browser()
    r = await b.get(f"{G}/start", params={"next": target} if target else {})
    query = parse_qs(urlparse(r.headers["location"]).query)
    stack.app.state.test_nonce = query["nonce"][0]
    r = await b.get(f"{G}/callback", params={"state": query["state"][0], "code": "abc"})
    assert r.headers["location"] == "http://localhost:3000/home"


async def test_google_token_endpoint_failure(stack: Stack) -> None:
    stack.app.state.http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(500))
    )
    b = await stack.browser()
    state = await start(stack, b)
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"].endswith("/login?error=google")


async def test_google_does_not_sign_in_an_account_set_for_deletion(stack: Stack) -> None:
    google(stack)
    b = await stack.browser()
    state = await start(stack, b)
    await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    await sql("UPDATE users SET delete_after = now() + interval '7 days'")
    b = await stack.browser()
    state = await start(stack, b)
    r = await b.get(f"{G}/callback", params={"state": state, "code": "abc"})
    assert r.headers["location"] == "http://localhost:3000/login?error=deletion_pending"
    assert (await b.get("/api/v1/auth/session")).json()["user"] is None

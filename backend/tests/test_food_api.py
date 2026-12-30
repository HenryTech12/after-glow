"""Food ordering with Chowdeck (P5, D-129 to D-133), against the Chowdeck stand-in: linking
over OAuth with PKCE, discovered tools, the quote, the "Place order" tap, payment checked
before it counts, order status, party notes, token refresh, unlink, and the refusals."""

from typing import Any
from urllib.parse import parse_qsl, urlsplit

import pytest
from httpx import ASGITransport, AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.integrations.chowdeck.stub import StubState, create_stub
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, Browser, Stack, make_settings
from tests.test_parties_api import cat as cat
from tests.test_parties_api import join, kids_profile, person, start
from tests.test_parties_api import sfu as sfu

API = "/api/v1"
CHOWDECK = "http://chowdeck"


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        food_enabled=True,
        chowdeck_mcp_url=f"{CHOWDECK}/mcp",
        public_api_url="http://test",
    )


class Chowdeck:
    """The stand-in, wired to the API the way the real one is reached: over HTTP."""

    def __init__(self, stack: Stack) -> None:
        self.state = StubState()
        api = AsyncClient(transport=ASGITransport(app=stack.app), base_url="http://test")
        stack.browsers.append(api)

        async def fetch(url: str) -> dict[str, Any] | None:
            r = await api.get(url.removeprefix("http://test"))
            return r.json() if r.status_code == 200 else None

        self.http = AsyncClient(
            transport=ASGITransport(app=create_stub(CHOWDECK, self.state, fetch)), base_url=CHOWDECK
        )
        stack.browsers.append(self.http)
        stack.app.state.food_http = self.http

    async def consent(self, b: Browser, decision: str = "allow") -> Any:
        """The person on Chowdeck's page: allows (or denies), then is sent back to us."""
        r = await b.post(f"{API}/food/link", json={"next": "/watch/okada-kings"})
        assert r.status_code == 200, r.text
        url = r.json()["authorize_url"]
        assert url.startswith(f"{CHOWDECK}/oauth/authorize?")
        query = dict(parse_qsl(urlsplit(url).query))
        assert query["code_challenge_method"] == "S256" and len(query["code_challenge"]) == 43
        assert query["client_id"] == "http://test/api/v1/food/client.json"
        assert query["resource"] == f"{CHOWDECK}/mcp"
        page = await self.http.get(url.removeprefix(CHOWDECK))
        assert page.status_code == 200 and "asks for no password" in page.text
        r = await self.http.post("/oauth/authorize", data={**query, "decision": decision})
        assert r.status_code == 302
        back = r.headers["location"]
        assert back.startswith("http://test/api/v1/food/oauth/callback?")
        return await b.get(back.removeprefix("http://test"))


@pytest.fixture
async def chowdeck(cat: Stack) -> Chowdeck:
    return Chowdeck(cat)


async def linked(stack: Stack, chowdeck: Chowdeck, email: str, name: str) -> Browser:
    b = await person(stack, email, name)
    r = await chowdeck.consent(b)
    assert r.status_code == 303, r.text
    assert r.headers["location"] == "http://localhost:3000/watch/okada-kings?chowdeck=linked"
    return b


async def tools(b: Browser) -> dict[str, str]:
    r = await b.get(f"{API}/food/tools")
    assert r.status_code == 200, r.text
    return {t["role"]: t["name"] for t in r.json()["tools"]}


async def fill_cart(b: Browser) -> None:
    roles = await tools(b)
    r = await b.post(
        f"{API}/food/tools/{roles['cart_add']}",
        json={
            "arguments": {"restaurant_id": "rst_mama_put", "item_id": "itm_jollof", "quantity": 2}
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["result"]["subtotal"] == 900000


async def quote(b: Browser, **extra: Any) -> dict[str, Any]:
    r = await b.post(f"{API}/food/quotes", json={"arguments": {"address_id": "adr_home"}, **extra})
    assert r.status_code == 200, r.text
    return dict(r.json())


async def scalar(statement: str) -> Any:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        value = (await conn.execute(text(statement))).scalar()
    await engine.dispose()
    return value


async def fresh_status(order_id: str) -> None:
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.delete(f"food:order:{order_id}")
    await redis.aclose()


async def test_food_is_off_until_turned_on_and_closed_to_guests_and_kids(
    stack: Stack, settings: Settings, chowdeck: Chowdeck
) -> None:
    guest = await stack.browser()
    assert (await guest.get(f"{API}/food/tools")).status_code == 401
    b = await person(stack, "ada@example.com", "Ada")
    await kids_profile(b)
    r = await b.post(f"{API}/food/link", json={})
    assert r.status_code == 403 and r.json()["error"]["code"] == "FOOD_KIDS"
    settings.food_enabled = False
    try:
        assert (await b.get(f"{API}/food/link")).json() == {
            "enabled": False,
            "linked": False,
            "linked_at": None,
            "scopes": [],
        }
        r = await b.get(f"{API}/food/client.json")
        assert r.status_code == 404 and r.json()["error"]["code"] == "FOOD_OFF"
    finally:
        settings.food_enabled = True


async def test_linking_uses_pkce_stores_sealed_tokens_and_unlink_forgets_them(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    doc = (await (await stack.browser()).get(f"{API}/food/client.json")).json()
    assert doc["redirect_uris"] == ["http://test/api/v1/food/oauth/callback"]
    assert doc["token_endpoint_auth_method"] == "none"
    b = await person(stack, "ada@example.com", "Ada")
    assert (await b.get(f"{API}/food/link")).json()["linked"] is False
    r = await b.get(f"{API}/food/tools")
    assert r.status_code == 409 and r.json()["error"]["code"] == "FOOD_NOT_LINKED"
    denied = await chowdeck.consent(b, "deny")
    assert denied.headers["location"].endswith("?chowdeck=denied")
    r = await chowdeck.consent(b)
    assert r.headers["location"].endswith("?chowdeck=linked")
    status = (await b.get(f"{API}/food/link")).json()
    assert status["linked"] and "checkout:write" in status["scopes"]
    # A used state can't link again.
    again = await b.get(f"{API}/food/oauth/callback?state=nope&code=x")
    assert again.headers["location"].endswith("/settings?chowdeck=error")
    [token] = chowdeck.state.access
    sealed = await scalar("SELECT access_enc FROM food_links")
    assert token not in sealed and len(sealed) > 40
    assert (await b.delete(f"{API}/food/link")).status_code == 204
    assert (await b.get(f"{API}/food/link")).json()["linked"] is False
    r = await b.get(f"{API}/food/tools")
    assert r.json()["error"]["code"] == "FOOD_NOT_LINKED"


async def test_tools_come_from_tools_list_and_checkout_tools_cant_be_called_directly(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    b = await linked(stack, chowdeck, "ada@example.com", "Ada")
    roles = await tools(b)
    assert roles["prepare"] == "prepare_checkout" and roles["confirm"] == "confirm_checkout"
    assert {"addresses", "restaurants", "menu", "cart_add", "cart_view"} <= set(roles)
    r = await b.post(
        f"{API}/food/tools/{roles['restaurants']}",
        json={"arguments": {"address_id": "adr_home", "unknown": "dropped"}},
    )
    assert r.status_code == 200 and len(r.json()["result"]["restaurants"]) == 2
    r = await b.post(f"{API}/food/tools/{roles['restaurants']}", json={"arguments": {}})
    assert r.status_code == 422
    for name in ("confirm_checkout", "prepare_checkout"):
        r = await b.post(f"{API}/food/tools/{name}", json={"arguments": {"checkout_id": "x"}})
        assert r.status_code == 403 and r.json()["error"]["code"] == "FOOD_USE_CHECKOUT"
    r = await b.post(f"{API}/food/tools/not_a_tool", json={"arguments": {}})
    assert r.json()["error"]["code"] == "FOOD_TOOL_MISSING"
    r = await b.post(
        f"{API}/food/tools/{roles['menu']}", json={"arguments": {"restaurant_id": "x"}}
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "FOOD_TOOL_FAILED"


async def test_an_order_is_placed_only_by_the_tap_on_a_fresh_quote_and_paid_is_checked(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    b = await linked(stack, chowdeck, "ada@example.com", "Ada")
    await fill_cart(b)
    q = await quote(b, title_id="okada-kings")
    assert q["amount_minor"] == 900000 + 120000 + 30000 and q["currency"] == "NGN"
    assert q["lines"] == [
        {"name": "Party jollof with chicken", "quantity": 2, "amount_minor": 900000}
    ]
    assert {f["label"] for f in q["fees"]} == {"Subtotal", "Delivery fee", "Service fee"}
    assert "confirm_checkout" not in chowdeck.state.calls_by_tool()
    r = await b.post(f"{API}/food/quotes/{q['id']}/place")
    assert r.status_code == 400 and r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    r = await b.post(f"{API}/food/quotes/{q['id']}/place", headers={"idempotency-key": "tap-1"})
    assert r.status_code == 200, r.text
    order = r.json()
    assert order["payment"] == "paid" and order["amount_minor"] == q["amount_minor"]
    assert order["title_id"] == "okada-kings" and order["status"] == "confirmed"
    assert [s["status"] for s in order["timeline"]] == ["confirmed"]
    # The same tap again gives the same order; the quote can't be used for a second one.
    r = await b.post(f"{API}/food/quotes/{q['id']}/place", headers={"idempotency-key": "tap-1"})
    assert r.json()["id"] == order["id"]
    r = await b.post(f"{API}/food/quotes/{q['id']}/place", headers={"idempotency-key": "tap-2"})
    assert r.status_code == 410 and r.json()["error"]["code"] == "FOOD_QUOTE_EXPIRED"
    assert chowdeck.state.calls_by_tool().count("confirm_checkout") == 1
    # The order moves on in Chowdeck's simulation console; the pill sees it, gently.
    [oid] = chowdeck.state.orders
    await chowdeck.http.post(f"/_stub/orders/{oid}/advance")
    cached = (await b.get(f"{API}/food/orders/{order['id']}")).json()
    assert cached["status"] == "confirmed"  # asked Chowdeck under 15 s ago
    await fresh_status(order["id"])
    moved = (await b.get(f"{API}/food/orders/{order['id']}")).json()
    assert moved["status"] == "preparing" and len(moved["timeline"]) == 2
    for _ in range(3):
        await chowdeck.http.post(f"/_stub/orders/{oid}/advance")
    await fresh_status(order["id"])
    done = (await b.get(f"{API}/food/orders/{order['id']}")).json()
    assert done["status"] == "delivered" and done["delivered"] is True
    [listed] = (await b.get(f"{API}/food/orders")).json()["items"]
    assert listed["id"] == order["id"]
    other = await person(stack, "bayo@example.com", "Bayo")
    r = await other.get(f"{API}/food/orders/{order['id']}")
    assert r.status_code == 404


async def test_a_pending_payment_is_not_called_paid_until_chowdeck_says_so(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    b = await linked(stack, chowdeck, "ada@example.com", "Ada")
    chowdeck.state.payment = "pending"
    await fill_cart(b)
    q = await quote(b)
    order = (
        await b.post(f"{API}/food/quotes/{q['id']}/place", headers={"idempotency-key": "p"})
    ).json()
    assert order["payment"] == "pending" and order["status"] is None
    [cid] = chowdeck.state.checkouts
    await chowdeck.http.post(f"/_stub/checkouts/{cid}/pay", json={"outcome": "failed"})
    await fresh_status(order["id"])
    assert (await b.get(f"{API}/food/orders/{order['id']}")).json()["payment"] == "failed"


async def test_party_members_order_on_their_own_accounts_and_the_party_can_be_told(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    ada = await linked(stack, chowdeck, "ada@example.com", "Ada")
    bayo = await linked(stack, chowdeck, "bayo@example.com", "Bayo")
    chi = await person(stack, "chi@example.com", "Chi")
    p = await start(ada)
    assert (await join(bayo, p["code"])).status_code == 200
    await fill_cart(bayo)
    # Someone outside the party can't pin an order to it.
    await chowdeck.consent(chi)
    await fill_cart(chi)
    r = await chi.post(
        f"{API}/food/quotes",
        json={"arguments": {"address_id": "adr_home"}, "party_id": p["id"], "tell_party": True},
    )
    assert r.status_code == 404
    q = await quote(bayo, party_id=p["id"], tell_party=True)
    order = (
        await bayo.post(f"{API}/food/quotes/{q['id']}/place", headers={"idempotency-key": "b"})
    ).json()
    assert order["told_party"] is True
    messages = (await ada.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
    notes = [m["text"] for m in messages if m["kind"] == "system"]
    assert "Bayo ordered food 🍔" in notes
    assert not any("jollof" in n.lower() or "admiralty" in n.lower() for n in notes)
    # Two members, two Chowdeck customers: Ada's cart is her own.
    roles = await tools(ada)
    cart = (await ada.post(f"{API}/food/tools/{roles['cart_view']}", json={"arguments": {}})).json()
    assert cart["result"]["lines"] == []


async def test_an_expired_token_is_refreshed_and_a_dead_link_asks_to_link_again(
    stack: Stack, chowdeck: Chowdeck
) -> None:
    b = await linked(stack, chowdeck, "ada@example.com", "Ada")
    first_refresh = set(chowdeck.state.refresh)
    await chowdeck.http.post("/_stub/expire")
    roles = await tools(b)
    r = await b.post(f"{API}/food/tools/{roles['addresses']}", json={"arguments": {}})
    assert r.status_code == 200, r.text
    assert set(chowdeck.state.refresh).isdisjoint(first_refresh)  # rotated
    await chowdeck.http.post("/_stub/expire")
    chowdeck.state.refresh.clear()
    r = await b.post(f"{API}/food/tools/{roles['addresses']}", json={"arguments": {}})
    assert r.status_code == 409 and r.json()["error"]["code"] == "FOOD_LINK_EXPIRED"
    assert (await b.get(f"{API}/food/link")).json()["linked"] is False


def test_the_outcome_goes_before_a_fragment() -> None:
    from app.modules.food.router import with_outcome

    assert with_outcome("/settings", "linked") == "/settings?chowdeck=linked"
    assert with_outcome("/settings#connected-apps", "denied") == (
        "/settings?chowdeck=denied#connected-apps"
    )
    assert with_outcome("/watch/x?t=10#a", "error") == "/watch/x?t=10&chowdeck=error#a"

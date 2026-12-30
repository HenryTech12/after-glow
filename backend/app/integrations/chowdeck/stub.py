"""A stand-in for Chowdeck's MCP server and its OAuth, for development, tests and CI only (P5).

It copies the surface the sandbox showed on 2026-12-30: protected-resource metadata at
`/.well-known/oauth-protected-resource/mcp`, authorization-server metadata, public clients
identified by a client ID metadata document (no registration endpoint), PKCE S256 only, the
`iss` parameter on the redirect, rotating refresh tokens, and a 401 with `WWW-Authenticate` for
a missing or expired token. The consent page has Allow and Deny buttons; no Chowdeck
credentials are ever involved.

Its tools act out one order from address to delivery, on made-up restaurants, so CI can run
the whole flow. Five names are the ones the product owner gave (prepare_checkout,
confirm_checkout, get_checkout_status, get_order_status, get_order_timeline). The other names
and every input schema are placeholders, not Chowdeck's: Afterglow reads tools, their roles
and their arguments from `tools/list`, so the real server's own names and schemas are what a
linked account uses. Amounts are integer minor units (kobo) with a currency code.

Order simulation, like the sandbox console: POST /_stub/orders/{order_id}/advance moves an
order one step on, POST /_stub/checkouts/{checkout_id}/pay settles a pending payment
(`{"outcome": "success" | "failed"}`). POST /_stub/expire makes every access token expire.

Run it: `python -m app.integrations.chowdeck.stub` (CHOWDECK_STUB_PORT, default 9400).
"""

import base64
import hashlib
import json
import os
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from html import escape
from typing import Any
from urllib.parse import parse_qsl, urlencode

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

SCOPES = [
    "identity:read",
    "addresses:write",
    "addresses:read",
    "catalog:read",
    "cart:write",
    "checkout:write",
    "orders:read",
]
ORDER_STEPS = ["confirmed", "preparing", "picked_up", "arriving", "delivered"]
RESTAURANTS: list[dict[str, Any]] = [
    {"id": "rst_mama_put", "name": "Mama Put Kitchen", "eta_min": 35, "rating": 4.6},
    {"id": "rst_suya_spot", "name": "Night Suya Spot", "eta_min": 25, "rating": 4.4},
]
MENUS: dict[str, list[dict[str, Any]]] = {
    "rst_mama_put": [
        {"id": "itm_jollof", "name": "Party jollof with chicken", "price": 450000},
        {"id": "itm_ofada", "name": "Ofada rice and ayamase", "price": 520000},
        {"id": "itm_dodo", "name": "Extra dodo", "price": 80000},
    ],
    "rst_suya_spot": [
        {"id": "itm_suya", "name": "Beef suya (large)", "price": 350000},
        {"id": "itm_kilishi", "name": "Kilishi pack", "price": 250000},
        {"id": "itm_zobo", "name": "Chilled zobo", "price": 100000},
    ],
}
DELIVERY_FEE = 120000
SERVICE_FEE = 30000


def _schema(props: dict[str, str], required: list[str]) -> dict[str, Any]:
    kinds = {"s": {"type": "string"}, "i": {"type": "integer", "minimum": 1}}
    return {
        "type": "object",
        "properties": {k: kinds[v] for k, v in props.items()},
        "required": required,
    }


TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_addresses",
        "description": "List the customer's saved delivery addresses.",
        "inputSchema": _schema({}, []),
    },
    {
        "name": "search_restaurants",
        "description": "Find restaurants that deliver to a saved address.",
        "inputSchema": _schema({"address_id": "s", "query": "s"}, ["address_id"]),
    },
    {
        "name": "get_menu",
        "description": "Get the menu items of a restaurant.",
        "inputSchema": _schema({"restaurant_id": "s"}, ["restaurant_id"]),
    },
    {
        "name": "add_to_cart",
        "description": "Add a menu item to the customer's cart, or change its quantity.",
        "inputSchema": _schema(
            {"restaurant_id": "s", "item_id": "s", "quantity": "i"},
            ["restaurant_id", "item_id", "quantity"],
        ),
    },
    {
        "name": "view_cart",
        "description": "Show the customer's cart.",
        "inputSchema": _schema({}, []),
    },
    {
        "name": "prepare_checkout",
        "description": "Price the cart for delivery to an address. Places nothing.",
        "inputSchema": _schema({"address_id": "s"}, ["address_id"]),
    },
    {
        "name": "confirm_checkout",
        "description": "Place the order for a prepared checkout.",
        "inputSchema": _schema({"checkout_id": "s"}, ["checkout_id"]),
    },
    {
        "name": "get_checkout_status",
        "description": "Payment status of a checkout.",
        "inputSchema": _schema({"checkout_id": "s"}, ["checkout_id"]),
    },
    {
        "name": "get_order_status",
        "description": "Current status of an order.",
        "inputSchema": _schema({"order_id": "s"}, ["order_id"]),
    },
    {
        "name": "get_order_timeline",
        "description": "Every step of an order so far.",
        "inputSchema": _schema({"order_id": "s"}, ["order_id"]),
    },
]


@dataclass
class Customer:
    cart: dict[str, int] = field(default_factory=dict)
    restaurant_id: str | None = None


async def form_of(request: Request) -> dict[str, str]:
    return dict(parse_qsl((await request.body()).decode(), keep_blank_values=True))


def _iso() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


FetchClient = Callable[[str], Awaitable[dict[str, Any] | None]]


async def _fetch(url: str) -> dict[str, Any] | None:
    try:
        async with httpx.AsyncClient(timeout=5) as http:
            r = await http.get(url)
        body = r.json() if r.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None
    return body if isinstance(body, dict) else None


@dataclass
class StubState:
    codes: dict[str, dict[str, str]] = field(default_factory=dict)
    access: dict[str, str] = field(default_factory=dict)  # token -> subject
    refresh: dict[str, str] = field(default_factory=dict)  # token -> subject
    sessions: set[str] = field(default_factory=set)
    calls: list[str] = field(default_factory=list)
    customers: dict[str, Customer] = field(default_factory=dict)
    checkouts: dict[str, dict[str, Any]] = field(default_factory=dict)
    orders: dict[str, dict[str, Any]] = field(default_factory=dict)
    tool_calls: list[str] = field(default_factory=list)
    # How a confirmed checkout's payment ends: settled at once, or left pending for /pay.
    payment: str = "success"

    def calls_by_tool(self) -> list[str]:
        return list(self.tool_calls)


def create_stub(
    base_url: str = "http://localhost:9400",
    state: StubState | None = None,
    fetch_client: FetchClient = _fetch,
) -> FastAPI:
    state = state or StubState()
    app = FastAPI(title="Chowdeck stand-in")
    app.state.stub = state
    base = base_url.rstrip("/")

    def unauthorized() -> JSONResponse:
        return JSONResponse(
            {
                "error": "invalid_token",
                "error_description": "Reconnect your Chowdeck account to continue.",
            },
            status_code=401,
            headers={
                "WWW-Authenticate": (
                    f'Bearer resource_metadata="{base}/.well-known/oauth-protected-resource/mcp",'
                    ' error="invalid_token"'
                )
            },
        )

    @app.get("/.well-known/oauth-protected-resource/mcp")
    async def resource() -> dict[str, Any]:
        return {
            "resource": f"{base}/mcp",
            "authorization_servers": [base],
            "scopes_supported": SCOPES,
            "bearer_methods_supported": ["header"],
        }

    @app.get("/.well-known/oauth-authorization-server")
    async def server() -> dict[str, Any]:
        return {
            "issuer": base,
            "authorization_endpoint": f"{base}/oauth/authorize",
            "token_endpoint": f"{base}/oauth/token",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "token_endpoint_auth_methods_supported": ["none"],
            "code_challenge_methods_supported": ["S256"],
            "client_id_metadata_document_supported": True,
            "authorization_response_iss_parameter_supported": True,
            "scopes_supported": SCOPES,
        }

    async def verified(client_id: str, redirect_uri: str) -> dict[str, Any] | None:
        if not client_id.startswith(("https://", "http://")):
            return None
        doc = await fetch_client(client_id)
        if not doc or doc.get("client_id") != client_id:
            return None
        return doc if redirect_uri in (doc.get("redirect_uris") or []) else None

    def bad_client() -> JSONResponse:
        return JSONResponse(
            {"error": "invalid_client", "error_description": "This app could not be verified."},
            status_code=400,
        )

    @app.get("/oauth/authorize", response_model=None)
    async def consent(request: Request) -> HTMLResponse | JSONResponse:
        q = request.query_params
        doc = await verified(q.get("client_id", ""), q.get("redirect_uri", ""))
        if doc is None:
            return bad_client()
        if q.get("code_challenge_method") != "S256" or not q.get("code_challenge"):
            return JSONResponse({"error": "invalid_request"}, status_code=400)
        hidden = "".join(
            f'<input type="hidden" name="{escape(k)}" value="{escape(v)}">' for k, v in q.items()
        )
        name = escape(str(doc.get("client_name") or "This app"))
        return HTMLResponse(
            f"<!doctype html><title>Chowdeck stand-in</title><h1>Link {name} to Chowdeck?</h1>"
            "<p>Stand-in consent page for tests. It asks for no password.</p>"
            f'<form method="post">{hidden}<button name="decision" value="allow">Allow</button>'
            '<button name="decision" value="deny">Deny</button></form>'
        )

    @app.post("/oauth/authorize", response_model=None)
    async def decide(request: Request) -> RedirectResponse | JSONResponse:
        f = await form_of(request)
        if await verified(f.get("client_id", ""), f.get("redirect_uri", "")) is None:
            return bad_client()
        back = {"state": f.get("state", ""), "iss": base}
        if f.get("decision") != "allow":
            back["error"] = "access_denied"
        else:
            code = secrets.token_urlsafe(16)
            state.codes[code] = {
                "challenge": f.get("code_challenge", ""),
                "client_id": f["client_id"],
                "redirect_uri": f["redirect_uri"],
                "subject": f"cus_{secrets.token_hex(4)}",
            }
            back["code"] = code
        return RedirectResponse(f"{f['redirect_uri']}?{urlencode(back)}", status_code=302)

    def issue(subject: str) -> dict[str, Any]:
        access, refresh_token = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        state.access[access] = subject
        state.refresh[refresh_token] = subject
        return {
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": 3600,
            "refresh_token": refresh_token,
            "scope": " ".join(SCOPES),
        }

    @app.post("/oauth/token")
    async def token(request: Request) -> JSONResponse:
        f = await form_of(request)
        grant_type, code, code_verifier = (
            f.get("grant_type"),
            f.get("code", ""),
            f.get("code_verifier", ""),
        )
        client_id, redirect_uri = f.get("client_id", ""), f.get("redirect_uri", "")
        refresh_token = f.get("refresh_token", "")
        if grant_type == "authorization_code":
            grant = state.codes.pop(code, None)  # single use
            digest = hashlib.sha256(code_verifier.encode()).digest()
            challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
            if (
                grant is None
                or grant["challenge"] != challenge
                or grant["client_id"] != client_id
                or grant["redirect_uri"] != redirect_uri
            ):
                return JSONResponse({"error": "invalid_grant"}, status_code=400)
            return JSONResponse(issue(grant["subject"]))
        if grant_type == "refresh_token":
            subject = state.refresh.pop(refresh_token, None)  # rotated
            if subject is None:
                return JSONResponse({"error": "invalid_grant"}, status_code=400)
            return JSONResponse(issue(subject))
        return JSONResponse({"error": "unsupported_grant_type"}, status_code=400)

    @app.post("/_stub/expire")
    async def expire() -> dict[str, int]:
        n = len(state.access)
        state.access.clear()
        return {"expired": n}

    def ok(value: Any) -> dict[str, Any]:
        return {
            "content": [{"type": "text", "text": json.dumps(value)}],
            "structuredContent": value,
        }

    def fail(text: str) -> dict[str, Any]:
        return {"content": [{"type": "text", "text": text}], "isError": True}

    def priced(customer: Customer) -> tuple[list[dict[str, Any]], int]:
        menu = {i["id"]: i for i in MENUS.get(customer.restaurant_id or "", [])}
        lines = [
            {"item_id": k, "name": menu[k]["name"], "quantity": q, "amount": menu[k]["price"] * q}
            for k, q in customer.cart.items()
            if k in menu
        ]
        return lines, sum(line["amount"] for line in lines)

    def run(subject: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
        customer = state.customers.setdefault(subject, Customer())
        if name == "list_addresses":
            return ok(
                {
                    "addresses": [
                        {"id": "adr_home", "label": "Home", "line": "12 Admiralty Way, Lekki"},
                        {"id": "adr_work", "label": "Work", "line": "3 Broad Street, Lagos Island"},
                    ]
                }
            )
        if name == "search_restaurants":
            if args.get("address_id") not in ("adr_home", "adr_work"):
                return fail("Choose one of your saved addresses.")
            q = str(args.get("query") or "").lower()
            return ok({"restaurants": [r for r in RESTAURANTS if q in r["name"].lower()]})
        if name == "get_menu":
            items = MENUS.get(str(args.get("restaurant_id")))
            if items is None:
                return fail("That restaurant isn't available.")
            return ok({"items": [{**i, "currency": "NGN"} for i in items]})
        if name == "add_to_cart":
            rid, iid = str(args.get("restaurant_id")), str(args.get("item_id"))
            qty = args.get("quantity")
            if iid not in {i["id"] for i in MENUS.get(rid, [])} or not isinstance(qty, int):
                return fail("That item isn't on this menu.")
            if customer.restaurant_id != rid:
                customer.cart, customer.restaurant_id = {}, rid
            if qty <= 0:
                customer.cart.pop(iid, None)
            else:
                customer.cart[iid] = min(qty, 20)
        if name in ("add_to_cart", "view_cart"):
            lines, subtotal = priced(customer)
            return ok({"lines": lines, "subtotal": subtotal, "currency": "NGN"})
        if name == "prepare_checkout":
            lines, subtotal = priced(customer)
            if not lines:
                return fail("Your cart is empty.")
            cid = "chk_" + secrets.token_hex(6)
            total = subtotal + DELIVERY_FEE + SERVICE_FEE
            state.checkouts[cid] = {
                "subject": subject,
                "total": total,
                "status": "quoted",
                "order_id": None,
            }
            return ok(
                {
                    "checkout_id": cid,
                    "lines": lines,
                    "subtotal": subtotal,
                    "delivery_fee": DELIVERY_FEE,
                    "service_fee": SERVICE_FEE,
                    "total": total,
                    "currency": "NGN",
                    "eta_min": 35,
                }
            )
        checkout = state.checkouts.get(str(args.get("checkout_id")))
        if name in ("confirm_checkout", "get_checkout_status"):
            if checkout is None or checkout["subject"] != subject:
                return fail("We can't find that checkout.")
            if name == "confirm_checkout":
                if checkout["status"] != "quoted":
                    return fail("This checkout was already placed.")
                checkout["status"] = "paid" if state.payment == "success" else "pending"
                if checkout["status"] == "paid":
                    settle(checkout)
                customer.cart, customer.restaurant_id = {}, None
            return ok(
                {
                    "checkout_id": args["checkout_id"],
                    "payment_status": checkout["status"],
                    "order_id": checkout["order_id"],
                }
            )
        order = state.orders.get(str(args.get("order_id")))
        if name in ("get_order_status", "get_order_timeline"):
            if order is None or order["subject"] != subject:
                return fail("We can't find that order.")
            if name == "get_order_status":
                return ok({"order_id": args["order_id"], "status": order["steps"][-1]["status"]})
            return ok({"order_id": args["order_id"], "timeline": order["steps"]})
        return fail(f"Unknown tool {name}.")

    def settle(checkout: dict[str, Any]) -> None:
        oid = "ord_" + secrets.token_hex(6)
        checkout["order_id"] = oid
        state.orders[oid] = {
            "subject": checkout["subject"],
            "steps": [{"status": "confirmed", "at": _iso()}],
        }

    @app.post("/_stub/payment")
    async def payment(request: Request) -> dict[str, str]:
        state.payment = str((await request.json()).get("mode", "success"))
        return {"mode": state.payment}

    @app.post("/_stub/checkouts/{checkout_id}/pay", response_model=None)
    async def pay(checkout_id: str, request: Request) -> JSONResponse:
        checkout = state.checkouts.get(checkout_id)
        if checkout is None or checkout["status"] != "pending":
            return JSONResponse({"error": "not pending"}, status_code=409)
        outcome = str((await request.json()).get("outcome", "success"))
        checkout["status"] = "paid" if outcome == "success" else "failed"
        if checkout["status"] == "paid":
            settle(checkout)
        return JSONResponse({"status": checkout["status"], "order_id": checkout["order_id"]})

    @app.post("/_stub/orders/{order_id}/advance", response_model=None)
    async def advance(order_id: str) -> JSONResponse:
        order = state.orders.get(order_id)
        if order is None:
            return JSONResponse({"error": "no such order"}, status_code=404)
        done = len(order["steps"])
        if done < len(ORDER_STEPS):
            order["steps"].append({"status": ORDER_STEPS[done], "at": _iso()})
        return JSONResponse({"status": order["steps"][-1]["status"]})

    @app.post("/mcp", response_model=None)
    async def mcp(request: Request) -> JSONResponse:
        auth = request.headers.get("authorization", "")
        if not auth.startswith("Bearer ") or auth[7:] not in state.access:
            return unauthorized()
        message = await request.json()
        method = message.get("method")
        state.calls.append(str(method))
        if "id" not in message:
            return JSONResponse(None, status_code=202)
        reply: dict[str, Any] = {"jsonrpc": "2.0", "id": message["id"]}
        headers: dict[str, str] = {}
        if method == "initialize":
            session = secrets.token_hex(8)
            state.sessions.add(session)
            headers["Mcp-Session-Id"] = session
            reply["result"] = {
                "protocolVersion": "2025-06-18",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "chowdeck-stand-in", "version": "0"},
            }
        elif request.headers.get("mcp-session-id") not in state.sessions:
            return JSONResponse({"error": "Unknown session"}, status_code=404)
        elif method == "tools/list":
            reply["result"] = {"tools": TOOLS}
        elif method == "tools/call":
            params = message.get("params") or {}
            subject = state.access[auth[7:]]
            state.tool_calls.append(str(params.get("name")))
            reply["result"] = run(subject, str(params.get("name")), params.get("arguments") or {})
        else:
            reply["error"] = {"code": -32601, "message": "Method not found"}
        return JSONResponse(reply, headers=headers)

    return app


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("CHOWDECK_STUB_PORT", "9400"))
    uvicorn.run(create_stub(f"http://localhost:{port}"), host="127.0.0.1", port=port)

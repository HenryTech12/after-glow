"""Food ordering with Chowdeck (P5, D-129 to D-133). See the module's router for the routes.

Rules this file keeps:
- Tools are whatever Chowdeck's `tools/list` returns. Each gets a role from its name and
  input schema, and every call's arguments come from that schema (`fill`).
- An order is placed only by `place`, which only the "Place order" request calls, on a quote
  this account prepared minutes before (single use). Nothing else calls the confirm tool.
- "Paid" is only ever what Chowdeck's checkout status says.
- Amounts stay integer minor units with the currency Chowdeck gave; none means no quote.
"""

import json
import logging
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import security
from app.core.config import Settings
from app.core.errors import AppError
from app.integrations import chowdeck
from app.modules.audit.service import record
from app.modules.food.models import FoodLink, FoodOrder
from app.modules.parties import service as parties

logger = logging.getLogger(__name__)

LINK_STATE_SECONDS = 600
QUOTE_SECONDS = 900
ORDER_POLL_SECONDS = 15
CONFIRM, PREPARE = "confirm_checkout", "prepare_checkout"
CHECKOUT_STATUS, ORDER_STATUS, ORDER_TIMELINE = (
    "get_checkout_status",
    "get_order_status",
    "get_order_timeline",
)
NAMED = {
    PREPARE: "prepare",
    CONFIRM: "confirm",
    CHECKOUT_STATUS: "checkout_status",
    ORDER_STATUS: "order_status",
    ORDER_TIMELINE: "order_timeline",
}
# A tool that might move money or place an order is never called through the generic route.
_GUARDED = re.compile(r"confirm|checkout|pay|place|purchase|order_create|create_order")
_PAID = {"paid", "success", "successful", "succeeded", "completed", "complete", "confirmed"}
_FAILED = {"failed", "declined", "cancelled", "canceled", "abandoned", "expired", "reversed"}
_DELIVERED = {"delivered", "completed", "complete", "fulfilled"}


def now() -> datetime:
    return datetime.now(UTC)


def _off() -> AppError:
    return AppError("FOOD_OFF", "Food ordering isn't available yet.", 404)


def require_on(settings: Settings) -> None:
    if not settings.food_enabled:
        raise _off()


def _unavailable(exc: chowdeck.ChowdeckError) -> AppError:
    return AppError("FOOD_UNAVAILABLE", exc.message, 502)


# ---- OAuth ------------------------------------------------------------------------------------


def client_document(settings: Settings, brand: str) -> dict[str, Any]:
    """Our client ID metadata document: Chowdeck reads it to know who is asking."""
    return {
        "client_id": settings.food_client_id,
        "client_name": brand,
        "client_uri": settings.public_web_url,
        "redirect_uris": [settings.food_redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }


async def _server(redis: Redis, settings: Settings, http: httpx.AsyncClient) -> chowdeck.AuthServer:
    key = "food:auth_server"
    cached = await redis.get(key)
    if cached:
        data = json.loads(cached)
        return chowdeck.AuthServer(**{**data, "scopes": tuple(data["scopes"])})
    try:
        server = await chowdeck.discover(http, settings.chowdeck_mcp_url)
    except chowdeck.ChowdeckError as exc:
        raise _unavailable(exc) from exc
    await redis.set(key, json.dumps({**server.__dict__, "scopes": list(server.scopes)}), ex=3600)
    return server


async def start_link(
    redis: Redis, settings: Settings, http: httpx.AsyncClient, user_id: uuid.UUID, next_path: str
) -> str:
    server = await _server(redis, settings, http)
    verifier, challenge = chowdeck.pkce_pair()
    state = secrets.token_urlsafe(24)
    await redis.set(
        f"food:state:{state}",
        json.dumps({"user": str(user_id), "verifier": verifier, "next": next_path}),
        ex=LINK_STATE_SECONDS,
    )
    return chowdeck.authorize_url(
        server,
        client_id=settings.food_client_id,
        redirect_uri=settings.food_redirect_uri,
        state=state,
        challenge=challenge,
    )


@dataclass(frozen=True)
class Callback:
    outcome: str  # linked | denied | error
    next_path: str


async def finish_link(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    http: httpx.AsyncClient,
    *,
    state: str,
    code: str | None,
    error: str | None,
    iss: str | None,
) -> Callback:
    raw = await redis.getdel(f"food:state:{state}") if state else None  # single use
    if not raw:
        return Callback("error", "/settings")
    saved = json.loads(raw)
    next_path = saved["next"]
    if error or not code:
        return Callback("denied" if error == "access_denied" else "error", next_path)
    server = await _server(redis, settings, http)
    # RFC 9207: the answer must come from the server we sent the person to.
    if iss is not None and iss.rstrip("/") != server.issuer:
        return Callback("error", next_path)
    try:
        tokens = await chowdeck.exchange(
            http,
            server,
            code=code,
            verifier=saved["verifier"],
            client_id=settings.food_client_id,
            redirect_uri=settings.food_redirect_uri,
        )
    except chowdeck.ChowdeckError:
        return Callback("error", next_path)
    user_id = uuid.UUID(saved["user"])
    link = await db.get(FoodLink, user_id)
    if link is None:
        link = FoodLink(user_id=user_id)
        db.add(link)
    _store(settings, link, tokens)
    link.linked_at = now()
    await record(
        db, actor=user_id, action="food.linked", target_type="user", target_id=str(user_id)
    )
    await db.commit()
    await redis.delete(f"food:tools:{user_id}", f"food:mcp:{user_id}")
    return Callback("linked", next_path)


def _store(settings: Settings, link: FoodLink, tokens: chowdeck.Tokens) -> None:
    key = settings.data_encryption_key
    link.access_enc = security.encrypt(key, tokens.access_token)
    link.refresh_enc = security.encrypt(key, tokens.refresh_token) if tokens.refresh_token else None
    link.expires_at = tokens.expires_at
    link.scope = tokens.scope[:500]


async def status(db: AsyncSession, user_id: uuid.UUID) -> FoodLink | None:
    return await db.get(FoodLink, user_id)


async def unlink(db: AsyncSession, redis: Redis, user_id: uuid.UUID) -> None:
    link = await db.get(FoodLink, user_id)
    if link is not None:
        await db.delete(link)
        await record(
            db, actor=user_id, action="food.unlinked", target_type="user", target_id=str(user_id)
        )
        await db.commit()
    await redis.delete(f"food:tools:{user_id}", f"food:mcp:{user_id}")


# ---- Talking to Chowdeck as one customer ---------------------------------------------------


class Customer:
    """One account's link: refreshes its token when due, and once more if Chowdeck refuses it."""

    def __init__(
        self,
        db: AsyncSession,
        redis: Redis,
        settings: Settings,
        http: httpx.AsyncClient,
        link: FoodLink,
    ) -> None:
        self.db, self.redis, self.settings, self.http, self.link = db, redis, settings, http, link
        self._session: chowdeck.McpSession | None = None
        self._used: str | None = None  # the sealed access token the session was built with

    @property
    def user_id(self) -> uuid.UUID:
        return self.link.user_id

    async def _refresh(self) -> None:
        if not self.link.refresh_enc:
            raise chowdeck.TokenRejected("Your Chowdeck link has expired. Link it again.")
        lock = self.redis.lock(f"food:refresh:{self.user_id}", timeout=20, blocking_timeout=20)
        async with lock:
            await self.db.refresh(self.link)
            if self._used is not None and self.link.access_enc != self._used:
                # Another request refreshed while we waited: use its token.
                self._session = None
                return
            server = await _server(self.redis, self.settings, self.http)
            refresh_token = security.decrypt(
                self.settings.data_encryption_key, self.link.refresh_enc or ""
            )
            tokens = await chowdeck.refresh(
                self.http,
                server,
                refresh_token=refresh_token,
                client_id=self.settings.food_client_id,
            )
            _store(self.settings, self.link, tokens)
            self.link.refreshed_at = now()
            await self.db.commit()
        self._session = None
        await self.redis.delete(f"food:mcp:{self.user_id}")

    async def _mcp(self) -> chowdeck.McpSession:
        if self._session is None:
            if self.link.expires_at and self.link.expires_at <= now() + timedelta(seconds=60):
                await self._refresh()
            self._used = self.link.access_enc
            token = security.decrypt(self.settings.data_encryption_key, self.link.access_enc)
            known = await self.redis.get(f"food:mcp:{self.user_id}")
            self._session = chowdeck.McpSession(
                self.http, self.settings.chowdeck_mcp_url, token, str(known) if known else None
            )
        return self._session

    async def _with_token(self, act: Any) -> Any:
        try:
            try:
                result = await act(await self._mcp())
            except chowdeck.TokenRejected:
                await self._refresh()
                result = await act(await self._mcp())
        except chowdeck.TokenRejected as exc:
            await unlink(self.db, self.redis, self.user_id)
            raise AppError(
                "FOOD_LINK_EXPIRED", "Your Chowdeck link has expired. Link it again.", 409
            ) from exc
        if self._session and self._session.session_id:
            await self.redis.set(f"food:mcp:{self.user_id}", self._session.session_id, ex=1800)
        return result

    async def tools(self) -> list[chowdeck.Tool]:
        key = f"food:tools:{self.user_id}"
        cached = await self.redis.get(key)
        if cached:
            return [chowdeck.Tool(**t) for t in json.loads(cached)]
        try:
            tools = await self._with_token(lambda s: s.list_tools())
        except chowdeck.ChowdeckError as exc:
            raise _unavailable(exc) from exc
        await self.redis.set(
            key, json.dumps([t.__dict__ for t in tools]), ex=self.settings.food_tools_cache_seconds
        )
        # The names and roles Chowdeck offered: compare with D-129's role rules (RUNBOOK).
        logger.info(
            "food_tools_listed",
            extra={"tools": {t.name: role(t) for t in tools}},
        )
        return list(tools)

    async def tool(self, name: str) -> chowdeck.Tool:
        found = next((t for t in await self.tools() if t.name == name), None)
        if found is None:
            raise AppError("FOOD_TOOL_MISSING", "Chowdeck doesn't offer that step right now.", 502)
        return found

    async def call(self, name: str, arguments: dict[str, Any]) -> Any:
        try:
            return await self._with_token(lambda s: s.call(name, arguments))
        except chowdeck.ToolFailed as exc:
            raise AppError("FOOD_TOOL_FAILED", exc.message[:300], 422) from exc
        except chowdeck.ChowdeckError as exc:
            raise _unavailable(exc) from exc


async def customer(
    db: AsyncSession, redis: Redis, settings: Settings, http: httpx.AsyncClient, user_id: uuid.UUID
) -> Customer:
    require_on(settings)
    link = await db.get(FoodLink, user_id)
    if link is None:
        raise AppError("FOOD_NOT_LINKED", "Link your Chowdeck account first.", 409)
    return Customer(db, redis, settings, http, link)


# ---- Tools: roles and arguments ------------------------------------------------------------


def role(tool: chowdeck.Tool) -> str:
    if tool.name in NAMED:
        return NAMED[tool.name]
    name = tool.name.lower()
    if _GUARDED.search(name):
        return "guarded"
    required = set(tool.input_schema.get("required") or [])
    if "address" in name:
        return "addresses"
    if re.search(r"restaurant|vendor|store|outlet|kitchen", name):
        return "restaurants"
    if "cart" in name:
        return "cart_add" if any("item" in r or "quantity" in r for r in required) else "cart_view"
    if re.search(r"menu|item|product", name):
        return "menu"
    return "other"


_SCALARS = (str, int, float, bool)


def clean_arguments(tool: chowdeck.Tool, arguments: dict[str, Any]) -> dict[str, Any]:
    """Only the properties the tool declares, as plain short values."""
    props = tool.input_schema.get("properties") or {}
    out: dict[str, Any] = {}
    for k, v in arguments.items():
        if k not in props:
            continue
        if isinstance(v, str):
            v = v[:500]
        elif not isinstance(v, _SCALARS) and v is not None:
            raise AppError("VALIDATION_ERROR", f"{k} must be a plain value.", 422)
        out[k] = v
    missing = [r for r in tool.input_schema.get("required") or [] if out.get(r) in (None, "")]
    if missing:
        raise AppError("VALIDATION_ERROR", f"Missing {', '.join(missing)}.", 422)
    return out


def fill(tool: chowdeck.Tool, known: dict[str, Any]) -> dict[str, Any]:
    """Arguments for `tool` from values Chowdeck already gave us, matched by property name."""
    props = tool.input_schema.get("properties") or {}
    out = {k: known[k] for k in props if k in known}
    for k in props:
        if k in out:
            continue
        near = [n for n in known if n.endswith("_id") and (k.endswith(n) or n.endswith(k))]
        if len(near) == 1:
            out[k] = known[near[0]]
    missing = [r for r in tool.input_schema.get("required") or [] if r not in out]
    if missing:
        raise AppError(
            "FOOD_TOOL_ARGS",
            "Chowdeck asked for something we can't fill in, so nothing was ordered.",
            502,
            details={"missing": missing},
        )
    return out


def _refs(value: Any) -> dict[str, Any]:
    """The identifiers in a result (`checkout_id`, `order_id`, `id`...), top level only."""
    if not isinstance(value, dict):
        return {}
    return {
        k: v
        for k, v in value.items()
        if isinstance(v, str | int)
        and not isinstance(v, bool)
        and (k == "id" or k.endswith("_id"))
        and v not in ("", None)
    }


def _find(value: Any, keys: tuple[str, ...], kind: type | tuple[type, ...], depth: int = 3) -> Any:
    if depth < 0:
        return None
    if isinstance(value, dict):
        for k in keys:
            v = value.get(k)
            if isinstance(v, kind) and not isinstance(v, bool):
                return v
        for v in value.values():
            if isinstance(v, dict | list):
                found = _find(v, keys, kind, depth - 1)
                if found is not None:
                    return found
    if isinstance(value, list):
        for v in value[:20]:
            found = _find(v, keys, kind, depth - 1)
            if found is not None:
                return found
    return None


def _currency(value: Any) -> str | None:
    c = _find(value, ("currency", "currency_code"), str)
    return c.upper() if isinstance(c, str) and re.fullmatch(r"[A-Za-z]{3}", c) else None


def _text(value: Any, keys: tuple[str, ...]) -> str | None:
    found = _find(value, keys, str)
    return str(found).strip().lower()[:40] if found else None


# ---- Quote and order -----------------------------------------------------------------------


def _lines(result: Any) -> list[dict[str, Any]]:
    raw = result.get("lines") or result.get("items") if isinstance(result, dict) else None
    out = []
    for line in raw if isinstance(raw, list) else []:
        if not isinstance(line, dict):
            continue
        amount = _find(line, ("amount", "total", "price"), int, 0)
        name = line.get("name") or line.get("title")
        if isinstance(name, str) and isinstance(amount, int):
            qty = line.get("quantity")
            out.append(
                {
                    "name": name[:120],
                    "quantity": qty if isinstance(qty, int) and qty > 0 else 1,
                    "amount_minor": amount,
                }
            )
    return out[:50]


def _fees(result: Any) -> list[dict[str, Any]]:
    if not isinstance(result, dict):
        return []
    out = []
    for k, v in result.items():
        if (k == "subtotal" or k.endswith("_fee") or k in ("tax", "vat", "discount")) and (
            isinstance(v, int) and not isinstance(v, bool)
        ):
            out.append({"label": k.replace("_", " ").capitalize(), "amount_minor": v})
    return out


async def prepare(
    c: Customer,
    me: parties.Me,
    arguments: dict[str, Any],
    *,
    title_id: str | None,
    party_id: str | None,
    tell_party: bool,
) -> dict[str, Any]:
    if party_id:
        p, room_role = await parties.find(c.db, party_id, me)
        parties._require_in_room(room_role)
        parties._require_open(p)
    tool = await c.tool(PREPARE)
    await c.tool(CONFIRM)  # no quote without a way to place it
    result = await c.call(PREPARE, clean_arguments(tool, arguments))
    total = _find(result, ("total", "total_amount", "grand_total", "amount_due", "amount"), int)
    currency = _currency(result)
    if not isinstance(total, int) or total < 0 or currency is None:
        raise AppError(
            "FOOD_QUOTE_UNCLEAR",
            "Chowdeck's price didn't come through clearly, so we won't place this order.",
            502,
        )
    quote_id = "fq_" + secrets.token_urlsafe(12)
    expires = now() + timedelta(seconds=QUOTE_SECONDS)
    quote = {
        "id": quote_id,
        "amount_minor": total,
        "currency": currency,
        "lines": _lines(result),
        "fees": _fees(result),
        "eta_min": _find(result, ("eta_min", "eta_minutes", "eta"), int),
        "expires_at": expires.isoformat().replace("+00:00", "Z"),
    }
    await c.redis.set(
        f"food:quote:{quote_id}",
        json.dumps(
            {
                **quote,
                "user": str(c.user_id),
                "refs": _refs(result),
                "title_id": title_id,
                "party_id": party_id,
                "tell_party": bool(tell_party and party_id),
                "profile_name": me.profile.name,
            }
        ),
        ex=QUOTE_SECONDS,
    )
    return quote


def _payment(result: Any) -> str:
    word = _text(result, ("payment_status", "status", "state"))
    if word in _PAID:
        return "paid"
    if word in _FAILED:
        return "failed"
    return "pending"


def _payment_url(result: Any) -> str | None:
    url = _find(result, ("payment_url", "authorization_url", "checkout_url", "pay_url"), str)
    return url if isinstance(url, str) and url.startswith("https://") else None


async def place(c: Customer, quote_id: str, idempotency_key: str) -> FoodOrder:
    done_key = f"food:placed:{c.user_id}:{idempotency_key}"
    earlier = await c.redis.get(done_key)
    if earlier:
        order = await c.db.get(FoodOrder, uuid.UUID(str(earlier)))
        if order is not None:
            return order
    raw = await c.redis.getdel(f"food:quote:{quote_id}")  # single use: one tap, one order
    if not raw:
        raise AppError("FOOD_QUOTE_EXPIRED", "That price has expired. Check the order again.", 410)
    quote = json.loads(raw)
    if quote["user"] != str(c.user_id):
        raise AppError("FOOD_QUOTE_EXPIRED", "That price has expired. Check the order again.", 410)
    confirm = await c.tool(CONFIRM)
    args = fill(confirm, quote["refs"])
    try:
        result = await c._with_token(lambda s: s.call(CONFIRM, args))
    except chowdeck.ToolFailed as exc:
        raise AppError("FOOD_TOOL_FAILED", exc.message[:300], 422) from exc
    except chowdeck.ChowdeckError as exc:
        # The order may or may not have gone through: never let a retry order twice.
        raise AppError(
            "FOOD_PLACE_UNKNOWN",
            "We couldn't hear back from Chowdeck. Check your orders in the Chowdeck app before "
            "ordering again.",
            502,
        ) from exc
    refs = {**quote["refs"], **_refs(result)}
    order = FoodOrder(
        id=uuid.uuid4(),
        user_id=c.user_id,
        profile_name=quote["profile_name"][:60],
        title_id=quote["title_id"],
        party_id=quote["party_id"],
        tell_party=quote["tell_party"],
        refs=json.dumps(refs),
        amount_minor=quote["amount_minor"],
        currency=quote["currency"],
        payment="pending",
    )
    c.db.add(order)
    await record(
        c.db,
        actor=c.user_id,
        action="food.order_placed",
        target_type="food_order",
        target_id=str(order.id),
        details={"amount_minor": order.amount_minor, "currency": order.currency},
    )
    await c.db.commit()
    await c.redis.set(done_key, str(order.id), ex=86_400)
    await refresh_order(c, order, result, force=True)
    return order


async def refresh_order(
    c: Customer, order: FoodOrder, confirm_result: Any = None, *, force: bool = False
) -> dict[str, Any]:
    """Asks Chowdeck at most once every ORDER_POLL_SECONDS per order; between, the last answer."""
    cache = f"food:order:{order.id}"
    if not force:
        cached = await c.redis.get(cache)
        if cached:
            return dict(json.loads(cached))
    refs = json.loads(order.refs)
    extra: dict[str, Any] = {"payment_url": _payment_url(confirm_result), "timeline": []}
    if order.payment == "pending":
        tool = await c.tool(CHECKOUT_STATUS)
        result = await c.call(CHECKOUT_STATUS, fill(tool, refs))
        refs.update(_refs(result))
        order.payment = _payment(result)
        extra["payment_url"] = _payment_url(result) or extra["payment_url"]
    if order.payment == "paid" and any(k != "checkout_id" for k in refs if k.endswith("_id")):
        try:
            status_tool = await c.tool(ORDER_STATUS)
            result = await c.call(ORDER_STATUS, fill(status_tool, refs))
            order.status = _text(result, ("status", "state", "order_status"))
            timeline_tool = await c.tool(ORDER_TIMELINE)
            extra["timeline"] = _timeline(await c.call(ORDER_TIMELINE, fill(timeline_tool, refs)))
        except AppError as exc:
            if exc.code not in ("FOOD_TOOL_ARGS", "FOOD_TOOL_FAILED"):
                raise
        order.delivered = order.status in _DELIVERED
    order.refs = json.dumps(refs)
    order.updated_at = now()
    if order.payment == "paid" and order.tell_party and not order.announced and order.party_id:
        order.announced = True
        message = parties._system(order.party_id, f"{order.profile_name} ordered food 🍔", c.db)
        await c.db.commit()
        await parties.announce(c.redis, c.settings, message)
    else:
        await c.db.commit()
    await c.redis.set(cache, json.dumps(extra), ex=ORDER_POLL_SECONDS)
    return extra


def _timeline(result: Any) -> list[dict[str, str]]:
    raw = None
    if isinstance(result, dict):
        raw = result.get("timeline") or result.get("steps") or result.get("events")
    out = []
    for step in raw if isinstance(raw, list) else []:
        if isinstance(step, dict):
            word = step.get("status") or step.get("name") or step.get("title")
            at = step.get("at") or step.get("time") or step.get("created_at")
            if isinstance(word, str):
                out.append({"status": word[:60], "at": at if isinstance(at, str) else ""})
    return out[:30]


async def recent(db: AsyncSession, user_id: uuid.UUID) -> list[FoodOrder]:
    since = now() - timedelta(hours=12)
    rows = await db.scalars(
        select(FoodOrder)
        .where(FoodOrder.user_id == user_id, FoodOrder.created_at > since)
        .order_by(FoodOrder.created_at.desc())
        .limit(5)
    )
    return list(rows)

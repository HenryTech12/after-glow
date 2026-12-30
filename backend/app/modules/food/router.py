"""Food ordering with Chowdeck (P5, D-129 to D-133). Accounts only, never kids profiles.

- GET    /food/client.json                our OAuth client ID metadata document (public)
- GET    /food/link                       is this account linked?
- POST   /food/link                       start linking: → the Chowdeck consent URL
- GET    /food/oauth/callback             Chowdeck sends the person back here
- DELETE /food/link                       unlink: forget the tokens
- GET    /food/tools                      the tools Chowdeck lists, each with a role
- POST   /food/tools/{name}               call a browsing tool (addresses, restaurants, menu, cart)
- POST   /food/quotes                     prepare_checkout: the price, nothing placed
- POST   /food/quotes/{id}/place          the "Place order" tap: confirm_checkout (Idempotency-Key)
- GET    /food/orders                     this account's orders of the last 12 hours
- GET    /food/orders/{id}                payment and delivery status, at most every 15 s upstream
"""

import json
import uuid
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Header, Path, Query, Request
from fastapi.responses import RedirectResponse

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import Account, CurrentProfile
from app.modules.auth.google import safe_next
from app.modules.catalogue.router import ViewerScope
from app.modules.food import service
from app.modules.food.models import FoodOrder
from app.modules.food.schemas import (
    FoodCallIn,
    FoodCallOut,
    FoodLinkIn,
    FoodLinkOut,
    FoodLinkStart,
    FoodOrderOut,
    FoodOrdersOut,
    FoodQuoteIn,
    FoodQuoteOut,
    FoodToolOut,
    FoodToolsOut,
)
from app.modules.parties import service as parties

router = APIRouter(prefix=f"{API_PREFIX}/food", tags=["food"])

CALLS = Limit("food_calls", 120, 600)
QUOTES = Limit("food_quotes", 20, 600)
ToolName = Annotated[str, Path(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_.-]+$")]
QuoteId = Annotated[str, Path(min_length=4, max_length=40, pattern=r"^fq_[A-Za-z0-9_-]+$")]


def _http(request: Request) -> httpx.AsyncClient:
    client: httpx.AsyncClient = (
        getattr(request.app.state, "food_http", None) or request.app.state.http
    )
    return client


Http = Annotated[httpx.AsyncClient, Depends(_http)]


def _me(who: CurrentProfile, scope: ViewerScope, settings: AppSettings) -> parties.Me:
    service.require_on(settings)
    if who.profile.kids:
        raise AppError("FOOD_KIDS", "Food ordering isn't available on kids profiles.", 403)
    return parties.me_of(who.user, who.profile, scope)


Me = Annotated[parties.Me, Depends(_me)]


def _order_out(order: FoodOrder, extra: dict[str, object] | None = None) -> FoodOrderOut:
    extra = extra or {}
    return FoodOrderOut(
        id=str(order.id),
        amount_minor=order.amount_minor,
        currency=order.currency,
        payment=order.payment,
        status=order.status,
        delivered=order.delivered,
        title_id=order.title_id,
        party_id=order.party_id,
        told_party=order.announced,
        payment_url=extra.get("payment_url"),
        timeline=extra.get("timeline") or [],
        created_at=order.created_at,
    )


@router.get("/client.json")
async def client_document(settings: AppSettings) -> dict[str, object]:
    service.require_on(settings)
    return service.client_document(settings, settings.brand_name)


@router.get("/link", response_model=FoodLinkOut)
async def link_status(account: Account, db: DbSession, settings: AppSettings) -> FoodLinkOut:
    if not settings.food_enabled:
        return FoodLinkOut(enabled=False, linked=False)
    link = await service.status(db, account.user.id)
    return FoodLinkOut(
        enabled=True,
        linked=link is not None,
        linked_at=link.linked_at if link else None,
        scopes=link.scope.split() if link else [],
    )


@router.post("/link", response_model=FoodLinkStart)
async def link_start(
    body: FoodLinkIn, me: Me, redis: RedisClient, settings: AppSettings, http: Http
) -> FoodLinkStart:
    await enforce(redis, Limit("food_link", 10, 600), str(me.user.id), "Try linking again shortly.")
    url = await service.start_link(
        redis, settings, http, me.user.id, safe_next(body.next or "/settings")
    )
    return FoodLinkStart(authorize_url=url)


@router.get("/oauth/callback")
async def link_callback(
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    http: Http,
    state: Annotated[str, Query(max_length=100)] = "",
    code: Annotated[str | None, Query(max_length=2000)] = None,
    error: Annotated[str | None, Query(max_length=100)] = None,
    iss: Annotated[str | None, Query(max_length=300)] = None,
) -> RedirectResponse:
    service.require_on(settings)
    done = await service.finish_link(
        db, redis, settings, http, state=state, code=code, error=error, iss=iss
    )
    web = settings.public_web_url.rstrip("/")
    return RedirectResponse(f"{web}{with_outcome(done.next_path, done.outcome)}", status_code=303)


def with_outcome(next_path: str, outcome: str) -> str:
    """Adds ?chowdeck=<outcome> to the path, before any #fragment."""
    path, hash_mark, fragment = next_path.partition("#")
    sep = "&" if "?" in path else "?"
    return f"{path}{sep}chowdeck={outcome}{hash_mark}{fragment}"


@router.delete("/link", status_code=204)
async def link_remove(
    account: Account, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    service.require_on(settings)
    await service.unlink(db, redis, account.user.id)


@router.get("/tools", response_model=FoodToolsOut)
async def tools(
    me: Me, db: DbSession, redis: RedisClient, settings: AppSettings, http: Http
) -> FoodToolsOut:
    c = await service.customer(db, redis, settings, http, me.user.id)
    return FoodToolsOut(
        tools=[
            FoodToolOut(
                name=t.name,
                description=t.description[:500],
                role=service.role(t),
                input_schema=t.input_schema,
            )
            for t in await c.tools()
        ]
    )


@router.post("/tools/{name}", response_model=FoodCallOut)
async def call_tool(
    name: ToolName,
    body: FoodCallIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    http: Http,
) -> FoodCallOut:
    await enforce(redis, CALLS, str(me.user.id), "That's a lot of requests. Try again shortly.")
    c = await service.customer(db, redis, settings, http, me.user.id)
    tool = await c.tool(name)
    if service.role(tool) in ("prepare", "confirm", "guarded"):
        raise AppError("FOOD_USE_CHECKOUT", "Prices and orders go through the checkout steps.", 403)
    if len(json.dumps(body.arguments, default=str)) > 4000:
        raise AppError("VALIDATION_ERROR", "That request is too long.", 422)
    result = await c.call(tool.name, service.clean_arguments(tool, body.arguments))
    return FoodCallOut(result=result)


@router.post("/quotes", response_model=FoodQuoteOut)
async def quote(
    body: FoodQuoteIn,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    http: Http,
) -> FoodQuoteOut:
    await enforce(redis, QUOTES, str(me.user.id), "That's a lot of checkouts. Try again shortly.")
    c = await service.customer(db, redis, settings, http, me.user.id)
    out = await service.prepare(
        c,
        me,
        body.arguments,
        title_id=body.title_id,
        party_id=body.party_id,
        tell_party=body.tell_party,
    )
    return FoodQuoteOut.model_validate(out)


@router.post("/quotes/{quote_id}/place", response_model=FoodOrderOut)
async def place(
    quote_id: QuoteId,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    http: Http,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=100)] = None,
) -> FoodOrderOut:
    if not idempotency_key:
        raise AppError("IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.", 400)
    c = await service.customer(db, redis, settings, http, me.user.id)
    order = await service.place(c, quote_id, idempotency_key)
    extra = await service.refresh_order(c, order)
    return _order_out(order, extra)


@router.get("/orders", response_model=FoodOrdersOut)
async def orders(me: Me, db: DbSession) -> FoodOrdersOut:
    return FoodOrdersOut(items=[_order_out(o) for o in await service.recent(db, me.user.id)])


@router.get("/orders/{order_id}", response_model=FoodOrderOut)
async def order(
    order_id: uuid.UUID,
    me: Me,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    http: Http,
) -> FoodOrderOut:
    found = await db.get(FoodOrder, order_id)
    if found is None or found.user_id != me.user.id:
        raise AppError("FOOD_ORDER_NOT_FOUND", "We can't find that order.", 404)
    if found.delivered or found.payment == "failed":
        return _order_out(found)
    c = await service.customer(db, redis, settings, http, me.user.id)
    return _order_out(found, await service.refresh_order(c, found))

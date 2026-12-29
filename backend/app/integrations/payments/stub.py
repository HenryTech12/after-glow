"""A stand-in for Paystack's API, for development, tests and CI only (D-107).

Paystack can't be reached from CI, and a test must not depend on it. This app answers the calls
`Paystack` makes, in the shapes it reads, and keeps its state in memory:

- POST /transaction/initialize, GET /transaction/verify/{reference}
- POST /plan, GET /subscription/{code}, POST /subscription/disable
- POST /refund, GET /refund/{id}
- GET  /checkout/{code}: a plain test checkout page ("Pay" with card, bank transfer or USSD,
  or "Decline"). Paying sends the signed webhooks Paystack would send (charge.success, and
  subscription.create for a plan) and then sends the browser to the callback URL.
- POST /_stub/subscriptions/{code}/renew {"fail": bool}: a renewal charge, or a failed one.
- POST /_stub/refunds/{id}/{outcome}: settle a refund (processed or failed).

It signs webhooks with the same secret key as the API, as Paystack does. Settings refuse this
base URL in staging and production, so a deployed API can never talk to it.

Run it: `python -m app.integrations.payments.stub` (PAYSTACK_STUB_PORT, default 9200; it posts
webhooks to PAYSTACK_STUB_WEBHOOK_URL with PAYSTACK_SECRET_KEY).
"""

import asyncio
import json
import os
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from html import escape
from typing import Any
from urllib.parse import parse_qs, urlencode

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from app.integrations.payments import sign

Deliver = Callable[[bytes, dict[str, str]], Awaitable[None]]
INTERVAL_DAYS = {"monthly": 30, "annually": 365}


def _iso(at: datetime) -> str:
    return at.astimezone(UTC).isoformat().replace("+00:00", ".000Z")


@dataclass
class Txn:
    reference: str
    amount: int
    email: str
    callback_url: str
    metadata: str
    plan: str | None
    channels: list[str]
    id: int
    status: str = "ongoing"
    channel: str | None = None
    paid_at: datetime | None = None


@dataclass
class Sub:
    code: str
    plan: str
    email: str
    customer: str
    token: str
    next_payment: datetime
    status: str = "active"


@dataclass
class StubState:
    secret: str
    deliver: Deliver
    txns: dict[str, Txn] = field(default_factory=dict)
    codes: dict[str, str] = field(default_factory=dict)  # access code -> reference
    plans: dict[str, dict[str, Any]] = field(default_factory=dict)
    subs: dict[str, Sub] = field(default_factory=dict)
    refunds: dict[str, dict[str, Any]] = field(default_factory=dict)
    customers: dict[str, str] = field(default_factory=dict)
    seq: int = 1000
    # When set, a refund settles as processed by itself after this many seconds (live e2e).
    auto_refund_seconds: float | None = None
    # Webhooks Paystack sends after it has answered the call that caused them.
    later: set["asyncio.Task[None]"] = field(default_factory=set)

    def next_id(self) -> int:
        self.seq += 1
        return self.seq

    def customer(self, email: str) -> str:
        return self.customers.setdefault(email, f"CUS_{secrets.token_hex(6)}")

    def txn_json(self, t: Txn) -> dict[str, Any]:
        plan = self.plans.get(t.plan or "")
        return {
            "id": t.id,
            "reference": t.reference,
            "status": t.status,
            "amount": t.amount,
            "currency": "NGN",
            "channel": t.channel,
            "paid_at": _iso(t.paid_at) if t.paid_at else None,
            "metadata": t.metadata,
            "customer": {"email": t.email, "customer_code": self.customer(t.email)},
            "plan": plan["plan_code"] if plan else None,
            "plan_object": plan or {},
        }

    def sub_json(self, s: Sub) -> dict[str, Any]:
        return {
            "subscription_code": s.code,
            "email_token": s.token,
            "status": s.status,
            "next_payment_date": _iso(s.next_payment),
            "plan": self.plans[s.plan],
            "customer": {"email": s.email, "customer_code": s.customer},
        }

    def send_later(self, event: str, data: dict[str, Any]) -> None:
        """Like Paystack, a webhook caused by an API call arrives after the call returns: the
        caller may still hold the locks its own handler needs."""
        task = asyncio.get_running_loop().create_task(self.send(event, data))
        self.later.add(task)
        task.add_done_callback(self.later.discard)

    async def drain(self) -> None:
        """Waits for the webhooks still to be sent (tests)."""
        while self.later:
            await asyncio.gather(*list(self.later))

    async def send(self, event: str, data: dict[str, Any]) -> None:
        body = json.dumps({"event": event, "data": data}, separators=(",", ":")).encode()
        await self.deliver(body, {"x-paystack-signature": sign(self.secret, body)})


def _ok(data: Any, message: str = "OK") -> JSONResponse:
    return JSONResponse({"status": True, "message": message, "data": data})


def _no(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"status": False, "message": message}, status_code=status)


def create_stub(state: StubState) -> FastAPI:
    app = FastAPI(title="Paystack stand-in", docs_url=None, redoc_url=None, openapi_url=None)

    def authorised(request: Request) -> bool:
        return request.headers.get("authorization") == f"Bearer {state.secret}"

    @app.middleware("http")
    async def keys(request: Request, call_next: Callable[[Request], Awaitable[Any]]) -> Any:
        open_paths = ("/checkout/", "/_stub/")
        if not request.url.path.startswith(open_paths) and not authorised(request):
            return _no("Invalid key", 401)
        return await call_next(request)

    @app.post("/transaction/initialize")
    async def initialize(request: Request) -> JSONResponse:
        body = await request.json()
        reference = str(body.get("reference") or f"T{secrets.token_hex(8)}")
        if reference in state.txns:
            return _no("Duplicate Transaction Reference")
        plan = body.get("plan") or None
        if plan and plan not in state.plans:
            return _no("Plan not found")
        amount = state.plans[plan]["amount"] if plan else int(body["amount"])
        state.txns[reference] = Txn(
            reference=reference,
            amount=amount,
            email=str(body["email"]),
            callback_url=str(body.get("callback_url") or ""),
            metadata=str(body.get("metadata") or "{}"),
            plan=plan,
            channels=list(body.get("channels") or ["card"]),
            id=state.next_id(),
        )
        code = secrets.token_urlsafe(9)
        state.codes[code] = reference
        base = str(request.base_url).rstrip("/")
        return _ok(
            {
                "authorization_url": f"{base}/checkout/{code}",
                "access_code": code,
                "reference": reference,
            },
            "Authorization URL created",
        )

    @app.get("/transaction/verify/{reference}")
    async def verify(reference: str) -> JSONResponse:
        t = state.txns.get(reference)
        if t is None:
            return _no("Transaction reference not found", 404)
        return _ok(state.txn_json(t), "Verification successful")

    @app.post("/plan")
    async def plan(request: Request) -> JSONResponse:
        body = await request.json()
        code = f"PLN_{secrets.token_hex(6)}"
        state.plans[code] = {
            "plan_code": code,
            "name": body["name"],
            "amount": int(body["amount"]),
            "interval": body["interval"],
            "currency": body.get("currency", "NGN"),
        }
        return _ok(state.plans[code], "Plan created")

    @app.get("/subscription/{code}")
    async def subscription(code: str) -> JSONResponse:
        s = state.subs.get(code)
        if s is None:
            return _no("Subscription not found", 404)
        return _ok(state.sub_json(s))

    @app.post("/subscription/disable")
    async def disable(request: Request) -> JSONResponse:
        body = await request.json()
        s = state.subs.get(str(body.get("code")))
        if s is None or s.token != body.get("token"):
            return _no("Subscription with code not found or already inactive", 404)
        s.status = "non-renewing"
        state.send_later("subscription.not_renew", state.sub_json(s))
        return _ok(None, "Subscription disabled successfully")

    @app.post("/refund")
    async def refund(request: Request) -> JSONResponse:
        body = await request.json()
        t = state.txns.get(str(body.get("transaction")))
        if t is None or t.status != "success":
            return _no("Transaction not found or not successful")
        done = sum(r["amount"] for r in state.refunds.values() if r["ref"] == t.reference)
        amount = int(body.get("amount") or t.amount - done)
        if amount <= 0 or done + amount > t.amount:
            return _no("Refund amount cannot be greater than the transaction amount")
        rid = str(state.next_id())
        state.refunds[rid] = {
            "id": int(rid),
            "amount": amount,
            "status": "pending",
            "ref": t.reference,
        }
        if state.auto_refund_seconds is not None:
            asyncio.get_running_loop().call_later(
                state.auto_refund_seconds,
                lambda: asyncio.ensure_future(settle(rid, "processed")),
            )
        return _ok(refund_json(rid), "Refund has been queued for processing")

    def refund_json(rid: str) -> dict[str, Any]:
        r = state.refunds[rid]
        return {
            "id": r["id"],
            "amount": r["amount"],
            "status": r["status"],
            "currency": "NGN",
            "transaction": {"reference": r["ref"], "id": state.txns[r["ref"]].id},
        }

    async def settle(rid: str, outcome: str) -> None:
        state.refunds[rid]["status"] = outcome
        data = refund_json(rid)
        data["transaction_reference"] = state.refunds[rid]["ref"]
        await state.send(f"refund.{outcome}", data)

    @app.get("/refund/{rid}")
    async def fetch_refund(rid: str) -> JSONResponse:
        if rid not in state.refunds:
            return _no("Refund not found", 404)
        return _ok(refund_json(rid))

    @app.post("/_stub/refunds/{rid}/{outcome}")
    async def settle_refund(rid: str, outcome: str) -> JSONResponse:
        if rid not in state.refunds or outcome not in ("processed", "failed"):
            return _no("No such refund or outcome", 404)
        await settle(rid, outcome)
        return _ok(refund_json(rid))

    @app.get("/checkout/{code}", response_class=HTMLResponse)
    async def checkout_page(code: str) -> HTMLResponse:
        reference = state.codes.get(code)
        if reference is None:
            return HTMLResponse("Checkout not found", status_code=404)
        t = state.txns[reference]
        options = "".join(
            f'<label><input type="radio" name="channel" value="{escape(c)}"'
            f"{' checked' if i == 0 else ''}> {escape(c)}</label> "
            for i, c in enumerate(t.channels)
        )
        return HTMLResponse(
            "<!doctype html><title>Paystack test stand-in</title>"
            "<h1>Paystack test stand-in</h1>"
            "<p>Development and CI only: no money moves.</p>"
            f"<p>{escape(t.email)} pays NGN {t.amount / 100:,.2f}"
            f"{' (subscription)' if t.plan else ''}.</p>"
            f'<form method="post"><fieldset><legend>Channel</legend>{options}</fieldset>'
            '<button name="outcome" value="success">Pay</button> '
            '<button name="outcome" value="failed">Decline</button></form>'
        )

    @app.post("/checkout/{code}")
    async def checkout_pay(code: str, request: Request) -> Any:
        form = parse_qs((await request.body()).decode())
        outcome = (form.get("outcome") or [""])[0]
        channel = (form.get("channel") or ["card"])[0]
        reference = state.codes.pop(code, None)
        if reference is None:
            return HTMLResponse("Checkout not found", status_code=404)
        t = state.txns[reference]
        t.channel = channel if channel in t.channels else t.channels[0]
        if outcome == "success":
            t.status, t.paid_at = "success", datetime.now(UTC)
            await state.send("charge.success", state.txn_json(t))
            if t.plan:
                interval = state.plans[t.plan]["interval"]
                s = Sub(
                    code=f"SUB_{secrets.token_hex(6)}",
                    plan=t.plan,
                    email=t.email,
                    customer=state.customer(t.email),
                    token=secrets.token_hex(8),
                    next_payment=t.paid_at + timedelta(days=INTERVAL_DAYS[interval]),
                )
                state.subs[s.code] = s
                await state.send("subscription.create", state.sub_json(s))
        else:
            t.status = "failed"
        query = urlencode({"trxref": reference, "reference": reference})
        return RedirectResponse(f"{t.callback_url}?{query}", status_code=303)

    @app.post("/_stub/subscriptions/{code}/renew")
    async def renew(code: str, request: Request) -> JSONResponse:
        s = state.subs.get(code)
        if s is None:
            return _no("Subscription not found", 404)
        body = await request.json() if await request.body() else {}
        plan = state.plans[s.plan]
        if body.get("fail"):
            s.status = "attention"
            await state.send(
                "invoice.payment_failed",
                {"subscription": state.sub_json(s), "amount": plan["amount"], "paid": False},
            )
            return _ok(state.sub_json(s))
        now = datetime.now(UTC)
        t = Txn(
            reference=f"RNW{secrets.token_hex(8)}",
            amount=plan["amount"],
            email=s.email,
            callback_url="",
            metadata="{}",
            plan=s.plan,
            channels=["card"],
            id=state.next_id(),
            status="success",
            channel="card",
            paid_at=now,
        )
        state.txns[t.reference] = t
        s.status = "active"
        s.next_payment = max(s.next_payment, now) + timedelta(days=INTERVAL_DAYS[plan["interval"]])
        await state.send("charge.success", state.txn_json(t))
        await state.send("invoice.update", {"subscription": state.sub_json(s), "paid": True})
        return _ok({"reference": t.reference, **state.sub_json(s)})

    return app


def http_deliver(url: str) -> Deliver:
    async def deliver(body: bytes, headers: dict[str, str]) -> None:
        async with httpx.AsyncClient(timeout=10) as client:
            await client.post(
                url, content=body, headers={**headers, "content-type": "application/json"}
            )

    return deliver


def main() -> None:  # pragma: no cover - a dev server
    import uvicorn

    secret = os.environ.get("PAYSTACK_SECRET_KEY", "")
    if not secret.startswith("sk_test_"):
        raise SystemExit("PAYSTACK_SECRET_KEY must be a test key (sk_test_...) for the stand-in")
    webhook = os.environ.get(
        "PAYSTACK_STUB_WEBHOOK_URL", "http://localhost:8000/api/v1/payments/paystack/webhook"
    )
    state = StubState(secret=secret, deliver=http_deliver(webhook), auto_refund_seconds=1.0)
    uvicorn.run(
        create_stub(state), host="127.0.0.1", port=int(os.environ.get("PAYSTACK_STUB_PORT", "9200"))
    )


if __name__ == "__main__":  # pragma: no cover
    main()

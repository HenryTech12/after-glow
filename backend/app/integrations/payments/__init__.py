"""Payments behind one interface (P2, D-107): Paystack only, pay per transaction.

Nothing the browser says about a payment is trusted. A checkout is opened here; the browser
pays on Paystack's own page and comes back with nothing but the reference. A webhook is only a
trigger: its signature is checked (HMAC-SHA512 of the raw body with the secret key, header
`x-paystack-signature`), and then the state it speaks of is read back from Paystack's API
(`verify` for a transaction, `subscription` for a subscription, `refund` for a refund) before
anything is granted or taken away.

`PAYSTACK_BASE_URL` points at the local stand-in (`app.integrations.payments.stub`) in
development and CI, where Paystack itself can't be reached; Settings refuses anything but
Paystack's own API when deployed, and live keys outside production.

Every call has a timeout and raises `PaymentsError` when Paystack can't be reached or answers
something unexpected: the caller then says "try again" and changes nothing.
"""

import hashlib
import hmac
import json
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

import httpx

from app.core.config import Settings

logger = logging.getLogger("afterglow.payments")

TIMEOUT = httpx.Timeout(10.0, connect=3.0)
# Card for subscriptions (Paystack renews only cards); all three for one-off payments.
ONE_OFF_CHANNELS = ["card", "bank_transfer", "ussd"]
SUBSCRIPTION_CHANNELS = ["card"]

Interval = Literal["monthly", "annually"]
# Our references, and renewal references Paystack makes: letters, digits, "-", "_", ".", "=".
REFERENCE = re.compile(r"[A-Za-z0-9_.=-]{6,100}")


class PaymentsError(Exception):
    """Paystack could not be reached, refused the call, or answered in an unexpected shape."""


def signature_ok(secret: str, body: bytes, signature: str | None) -> bool:
    if not signature:
        return False
    expected = hmac.new(secret.encode(), body, hashlib.sha512).hexdigest()
    return hmac.compare_digest(expected, signature.strip().lower())


def sign(secret: str, body: bytes) -> str:
    """What Paystack puts in `x-paystack-signature` (used by the stand-in and the tests)."""
    return hmac.new(secret.encode(), body, hashlib.sha512).hexdigest()


def _when(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


@dataclass(frozen=True)
class Checkout:
    authorization_url: str
    reference: str


@dataclass(frozen=True)
class Transaction:
    """A transaction as Paystack reports it, read back by reference."""

    reference: str
    provider_id: str
    status: str  # success, failed, abandoned, pending, ongoing, reversed, ...
    amount: int  # kobo
    currency: str
    channel: str | None
    paid_at: datetime | None
    email: str | None
    customer_code: str | None
    plan_code: str | None
    metadata: dict[str, Any]


@dataclass(frozen=True)
class RemoteSubscription:
    code: str
    status: str  # active, non-renewing, attention, completed, cancelled
    email_token: str | None
    next_payment_date: datetime | None
    plan_code: str | None
    customer_code: str | None


@dataclass(frozen=True)
class RemoteRefund:
    provider_id: str
    status: str  # pending, processing, processed, failed, needs-attention
    amount: int
    transaction_reference: str | None


class Payments(Protocol):
    name: str

    async def initialize(
        self,
        *,
        email: str,
        amount: int,
        reference: str,
        callback_url: str,
        channels: list[str],
        metadata: dict[str, Any],
        plan: str | None = None,
    ) -> Checkout: ...

    async def verify(self, reference: str) -> Transaction: ...

    async def create_plan(self, *, name: str, amount: int, interval: Interval) -> str: ...

    async def subscription(self, code: str) -> RemoteSubscription: ...

    async def disable_subscription(self, code: str, token: str) -> None: ...

    async def refund(self, *, reference: str, amount: int, note: str) -> RemoteRefund: ...

    async def fetch_refund(self, provider_id: str) -> RemoteRefund: ...


def _code(value: object, field: str) -> str | None:
    """Paystack sends a related record either as its code or as an object holding it."""
    if isinstance(value, str) and value:
        return value
    if isinstance(value, dict):
        inner = value.get(field)
        return inner if isinstance(inner, str) and inner else None
    return None


class Paystack:
    name = "paystack"

    def __init__(self, secret: str, base_url: str, http: httpx.AsyncClient) -> None:
        self._secret = secret
        self._base = base_url.rstrip("/")
        self._http = http

    async def _call(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        try:
            response = await self._http.request(
                method,
                f"{self._base}{path}",
                headers={"authorization": f"Bearer {self._secret}"},
                json=body,
                timeout=TIMEOUT,
            )
            payload: Any = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning(
                "paystack_unreachable", extra={"path": path, "error": type(exc).__name__}
            )
            raise PaymentsError(type(exc).__name__) from exc
        if (
            response.status_code >= 400
            or not isinstance(payload, dict)
            or not payload.get("status")
        ):
            message = payload.get("message") if isinstance(payload, dict) else None
            logger.warning(
                "paystack_refused",
                extra={"path": path, "status": response.status_code, "message": str(message)[:200]},
            )
            raise PaymentsError(str(message or response.status_code))
        return payload.get("data")

    async def initialize(
        self,
        *,
        email: str,
        amount: int,
        reference: str,
        callback_url: str,
        channels: list[str],
        metadata: dict[str, Any],
        plan: str | None = None,
    ) -> Checkout:
        body: dict[str, Any] = {
            "email": email,
            "amount": amount,
            "currency": "NGN",
            "reference": reference,
            "callback_url": callback_url,
            "channels": channels,
            "metadata": json.dumps(metadata, separators=(",", ":")),
        }
        if plan:
            body["plan"] = plan
        data = await self._call("POST", "/transaction/initialize", body)
        url = data.get("authorization_url") if isinstance(data, dict) else None
        # Paystack's checkout page (https), or the stand-in's own, under its base URL.
        if not isinstance(url, str) or not url.startswith(("https://", f"{self._base}/")):
            raise PaymentsError("no authorization_url")
        return Checkout(authorization_url=url, reference=reference)

    async def verify(self, reference: str) -> Transaction:
        if not REFERENCE.fullmatch(reference):
            raise PaymentsError("not one of our references")
        data = await self._call("GET", f"/transaction/verify/{reference}")
        if not isinstance(data, dict) or data.get("reference") != reference:
            raise PaymentsError("verify answered for another reference")
        raw_customer = data.get("customer")
        customer: dict[str, Any] = raw_customer if isinstance(raw_customer, dict) else {}
        raw_meta = data.get("metadata")
        if isinstance(raw_meta, str):
            try:
                raw_meta = json.loads(raw_meta)
            except ValueError:
                raw_meta = {}
        try:
            amount = int(data.get("amount") or 0)
        except (TypeError, ValueError) as exc:
            raise PaymentsError("amount") from exc
        return Transaction(
            reference=reference,
            provider_id=str(data.get("id") or ""),
            status=str(data.get("status") or ""),
            amount=amount,
            currency=str(data.get("currency") or ""),
            channel=data.get("channel") if isinstance(data.get("channel"), str) else None,
            paid_at=_when(data.get("paid_at") or data.get("paidAt")),
            email=customer.get("email") if isinstance(customer.get("email"), str) else None,
            customer_code=_code(customer, "customer_code"),
            plan_code=_code(data.get("plan"), "plan_code")
            or _code(data.get("plan_object"), "plan_code"),
            metadata=raw_meta if isinstance(raw_meta, dict) else {},
        )

    async def create_plan(self, *, name: str, amount: int, interval: Interval) -> str:
        data = await self._call(
            "POST",
            "/plan",
            {"name": name, "amount": amount, "interval": interval, "currency": "NGN"},
        )
        code = _code(data, "plan_code")
        if code is None:
            raise PaymentsError("no plan_code")
        return code

    async def subscription(self, code: str) -> RemoteSubscription:
        data = await self._call("GET", f"/subscription/{code}")
        if not isinstance(data, dict) or data.get("subscription_code") != code:
            raise PaymentsError("subscription answered for another code")
        token = data.get("email_token")
        return RemoteSubscription(
            code=code,
            status=str(data.get("status") or ""),
            email_token=token if isinstance(token, str) and token else None,
            next_payment_date=_when(data.get("next_payment_date")),
            plan_code=_code(data.get("plan"), "plan_code"),
            customer_code=_code(data.get("customer"), "customer_code"),
        )

    async def disable_subscription(self, code: str, token: str) -> None:
        await self._call("POST", "/subscription/disable", {"code": code, "token": token})

    def _refund(self, data: Any) -> RemoteRefund:
        if not isinstance(data, dict) or data.get("id") in (None, ""):
            raise PaymentsError("no refund id")
        transaction = data.get("transaction")
        return RemoteRefund(
            provider_id=str(data["id"]),
            status=str(data.get("status") or "pending"),
            amount=int(data.get("amount") or 0),
            transaction_reference=_code(transaction, "reference"),
        )

    async def refund(self, *, reference: str, amount: int, note: str) -> RemoteRefund:
        data = await self._call(
            "POST",
            "/refund",
            {"transaction": reference, "amount": amount, "currency": "NGN", "merchant_note": note},
        )
        return self._refund(data)

    async def fetch_refund(self, provider_id: str) -> RemoteRefund:
        return self._refund(await self._call("GET", f"/refund/{provider_id}"))


def payments_from_settings(settings: Settings, http: httpx.AsyncClient) -> Payments | None:
    if settings.payments_provider != "paystack" or not settings.paystack_secret_key:
        return None
    return Paystack(settings.paystack_secret_key, settings.paystack_base_url, http)

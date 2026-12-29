"""Prices and VAT (D-108). Every price is set in naira with VAT included, and shown that way.
A sale records the VAT inside it at the rate in force then, in whole kobo:

    vat = round(price * rate / (100 % + rate)),  net = price - vat

so `vat + net` is always exactly what the customer paid, whatever the rate becomes later.
"""

from dataclasses import dataclass
from typing import Literal

from app.core.config import Settings
from app.integrations.payments import Interval

Item = Literal["premium_monthly", "premium_yearly"]
INTERVAL_DAYS = {"monthly": 30, "yearly": 365}
PAYSTACK_INTERVAL: dict[str, Interval] = {"monthly": "monthly", "yearly": "annually"}


@dataclass(frozen=True)
class Split:
    amount_kobo: int
    vat_rate_bp: int
    vat_kobo: int
    net_kobo: int


def rate_bp(settings: Settings) -> int:
    return round(settings.vat_rate_pct * 100)


def split(amount_kobo: int, vat_rate_bp: int) -> Split:
    if amount_kobo <= 0:
        raise ValueError("amount must be positive")
    # Integer half-up rounding of amount * bp / (10000 + bp).
    denominator = 10_000 + vat_rate_bp
    vat = (2 * amount_kobo * vat_rate_bp + denominator) // (2 * denominator)
    return Split(amount_kobo, vat_rate_bp, vat, amount_kobo - vat)


def premium_price_kobo(settings: Settings, interval: str) -> int:
    naira = (
        settings.premium_monthly_price_ngn
        if interval == "monthly"
        else settings.premium_yearly_price_ngn
    )
    return naira * 100


def naira(kobo: int) -> str:
    """₦1,500 or ₦1,500.50: how a price reads in receipts."""
    whole, part = divmod(kobo, 100)
    return f"₦{whole:,}" + (f".{part:02d}" if part else "")

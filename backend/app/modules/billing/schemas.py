"""Billing API shapes (D-107 to D-113). Amounts are integers in kobo (1/100 naira), VAT included."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

Item = Literal["premium_monthly", "premium_yearly", "ticket", "party_tickets"]


class PremiumOffer(BaseModel):
    interval: Literal["monthly", "yearly"]
    price_kobo: int
    vat_kobo: int
    days: int


class Offers(BaseModel):
    available: bool
    currency: Literal["NGN"] = "NGN"
    vat_rate_pct: float
    prices_include_vat: bool = True
    premium: list[PremiumOffer]
    # Paystack renews only cards; bank transfer and USSD buy one period.
    renewing_channels: list[str]
    one_period_channels: list[str]
    benefits: list[str]
    free_max_height: int
    premium_max_height: int
    grace_days: int


class CheckoutIn(BaseModel):
    item: Item
    renew: bool = True
    title: str | None = Field(default=None, min_length=1, max_length=120)
    party_id: str | None = Field(default=None, min_length=1, max_length=24)
    seats: int | None = Field(default=None, ge=1, le=50)

    @model_validator(mode="after")
    def _fits(self) -> "CheckoutIn":
        if self.item in ("ticket", "party_tickets") and not self.title:
            raise ValueError("A ticket needs the title.")
        if self.item == "party_tickets" and (not self.party_id or not self.seats):
            raise ValueError("Party tickets need the party and the number of seats.")
        if self.item == "ticket" and (self.party_id or self.seats):
            raise ValueError("A single ticket has no party or seats.")
        return self


class CheckoutOut(BaseModel):
    reference: str
    authorization_url: str
    amount_kobo: int
    vat_kobo: int
    status: str


class VerifyIn(BaseModel):
    reference: str = Field(pattern=r"^[A-Za-z0-9_.=-]{6,100}$")


class PaymentOut(BaseModel):
    id: str
    reference: str
    purpose: str
    status: str
    item: str
    amount_kobo: int
    vat_kobo: int
    vat_rate_pct: float
    channel: str | None
    created_at: datetime
    paid_at: datetime | None
    refunded_kobo: int
    refund_state: str
    title_slug: str | None = None


class SubscriptionOut(BaseModel):
    interval: Literal["monthly", "yearly"]
    renews: bool
    status: str
    price_kobo: int
    current_period_end: datetime
    grace_until: datetime | None
    cancelled_at: datetime | None


class TicketOut(BaseModel):
    title_slug: str
    title: str
    starts_at: datetime
    ends_at: datetime
    source: Literal["purchase", "party"]


class BillingMe(BaseModel):
    premium: bool
    ads: bool
    max_height: int
    downloads: bool
    subscription: SubscriptionOut | None
    payments: list[PaymentOut]
    tickets: list[TicketOut]


class RefundIn(BaseModel):
    amount_kobo: int | None = Field(default=None, ge=100)
    reason: str = Field(min_length=3, max_length=500)
    end_access: bool = True


class RefundOut(BaseModel):
    id: str
    amount_kobo: int
    status: str
    reason: str
    end_access: bool
    created_at: datetime
    processed_at: datetime | None


class StudioPayment(PaymentOut):
    account: str | None
    email: str | None
    refunds: list[RefundOut]
    refundable_kobo: int


class StudioPayments(BaseModel):
    items: list[StudioPayment]
    next_cursor: str | None
    totals: dict[str, int]


class PremiereIn(BaseModel):
    starts_at: datetime
    ends_at: datetime
    price_kobo: int = Field(ge=10_000, le=100_000_000)
    access_hours: int = Field(ge=1, le=336)

    @model_validator(mode="after")
    def _window(self) -> "PremiereIn":
        if self.starts_at.tzinfo is None or self.ends_at.tzinfo is None:
            raise ValueError("Give times with their time zone.")
        if self.ends_at <= self.starts_at:
            raise ValueError("The premiere must end after it starts.")
        return self


class PremiereOut(BaseModel):
    starts_at: datetime
    ends_at: datetime
    price_kobo: int
    vat_kobo: int
    access_hours: int
    state: Literal["upcoming", "live", "over"]


class PremiereAccess(BaseModel):
    premiere: PremiereOut | None
    needs_ticket: bool
    ticket: TicketOut | None
    party_seats_left: int | None
    can_buy: bool
    reason: str | None

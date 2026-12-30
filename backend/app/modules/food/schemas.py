from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class FoodLinkOut(BaseModel):
    enabled: bool
    linked: bool
    linked_at: datetime | None = None
    scopes: list[str] = []


class FoodLinkIn(BaseModel):
    next: str | None = Field(default=None, max_length=500)


class FoodLinkStart(BaseModel):
    authorize_url: str


class FoodToolOut(BaseModel):
    name: str
    description: str
    role: str
    input_schema: dict[str, Any]


class FoodToolsOut(BaseModel):
    tools: list[FoodToolOut]


class FoodCallIn(BaseModel):
    arguments: dict[str, Any] = Field(default_factory=dict)


class FoodCallOut(BaseModel):
    result: Any


class FoodQuoteIn(BaseModel):
    arguments: dict[str, Any] = Field(default_factory=dict)
    title_id: str | None = Field(default=None, max_length=64)
    party_id: str | None = Field(default=None, max_length=24)
    tell_party: bool = False


class FoodLine(BaseModel):
    name: str
    quantity: int
    amount_minor: int


class FoodFee(BaseModel):
    label: str
    amount_minor: int


class FoodQuoteOut(BaseModel):
    id: str
    amount_minor: int
    currency: str
    lines: list[FoodLine]
    fees: list[FoodFee]
    eta_min: int | None
    expires_at: datetime


class FoodStep(BaseModel):
    status: str
    at: str


class FoodOrderOut(BaseModel):
    id: str
    amount_minor: int
    currency: str
    payment: Literal["pending", "paid", "failed"]
    status: str | None
    delivered: bool
    title_id: str | None
    party_id: str | None
    told_party: bool
    payment_url: str | None = None
    timeline: list[FoodStep] = []
    created_at: datetime


class FoodOrdersOut(BaseModel):
    items: list[FoodOrderOut]

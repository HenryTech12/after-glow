from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, Field


class PayoutBankOut(BaseModel):
    name: str
    code: str


class AccountResolveIn(BaseModel):
    bank_code: str = Field(min_length=2, max_length=12)
    account_number: str = Field(min_length=10, max_length=10)


class AccountResolveOut(BaseModel):
    token: str
    bank_name: str
    last4: str
    account_name: str


class AccountConfirmIn(BaseModel):
    token: str = Field(min_length=10, max_length=64)
    password: str = Field(default="", max_length=200)


class PayoutAccountOut(BaseModel):
    id: str
    bank_name: str
    last4: str
    account_name: str
    status: str
    hold_until: datetime | None
    created_at: datetime


class PayoutStatementRow(BaseModel):
    line_id: str
    month: date
    run_status: str
    earnings_kobo: int
    payable_kobo: int
    status: str
    transfer_reference: str | None
    transfer_status: str | None


class PayoutsMe(BaseModel):
    account: PayoutAccountOut | None
    pending: PayoutAccountOut | None
    balance_kobo: int
    reserve_held_kobo: int
    next_reserve_release: datetime | None
    minimum_kobo: int
    withholding_pct: float
    reserve_pct: float
    reserve_days: int
    hold_hours: int
    statements: list[PayoutStatementRow]


class PayoutPrepareIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-\d{2}$")


class PayoutApproveIn(BaseModel):
    digest: str = Field(min_length=64, max_length=64)


class PayoutEarningOut(BaseModel):
    title_id: str | None
    title_name: str
    kind: str
    views: int
    qualified_minutes: float
    excluded_minutes: float
    gross_kobo: int
    fees_kobo: int
    share_bp: int
    share_kobo: int


class PayoutTransferOut(BaseModel):
    id: str
    attempt: int
    reference: str
    amount_kobo: int
    status: str
    failure: str | None
    completed_at: datetime | None


class PayoutLineOut(BaseModel):
    id: str
    producer_id: str | None
    producer_name: str
    producer_email: str
    licensor: str
    earnings_kobo: int
    withholding_kobo: int
    reserve_kobo: int
    released_kobo: int
    carried_kobo: int
    payable_kobo: int
    status: str
    bank_name: str | None
    account_last4: str | None
    account_name: str | None
    name_differs: bool
    earnings: list[PayoutEarningOut]
    transfers: list[PayoutTransferOut]


class PayoutRunOut(BaseModel):
    id: str
    month: date
    status: str
    digest: str
    figures: dict[str, Any]
    prepared_by: str | None
    prepared_at: datetime
    approved_by: str | None
    approved_at: datetime | None
    total_payable_kobo: int
    paying: int


class PayoutRunDetail(PayoutRunOut):
    lines: list[PayoutLineOut]


class AdRevenueIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-\d{2}$")
    sponsor: str = Field(min_length=2, max_length=120)
    amount_ngn: float = Field(gt=0, le=1_000_000_000)
    ad_id: str | None = Field(default=None, max_length=24)
    note: str = Field(default="", max_length=300)


class AdRevenueOut(BaseModel):
    id: str
    month: date
    sponsor: str
    ad_id: str | None
    amount_kobo: int
    vat_kobo: int
    net_kobo: int
    note: str
    created_at: datetime


class WatchFlagIn(BaseModel):
    session_id: str = Field(min_length=8, max_length=32)
    note: str = Field(min_length=3, max_length=300)


class FlagClearIn(BaseModel):
    note: str = Field(min_length=3, max_length=300)


class WatchFlagOut(BaseModel):
    session_id: str
    reason: str
    note: str
    title_id: str
    user_id: str | None
    qualified_at: datetime | None
    credited_minutes: float
    device: str
    cleared_at: datetime | None
    clear_note: str | None


class PayoutBlockIn(BaseModel):
    user_id: str = Field(min_length=36, max_length=36)
    reason: str = Field(min_length=3, max_length=300)


class PayoutBlockOut(BaseModel):
    user_id: str
    display_name: str
    reason: str
    created_at: datetime

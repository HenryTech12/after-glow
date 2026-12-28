"""The producer dashboard (D-090): views, qualified watch time, earnings and the scenes that
drew the most reactions, for a producer's own titles (staff: every title)."""

from typing import Literal

from pydantic import BaseModel

Source = Literal["live", "demo"]


class DashboardTotals(BaseModel):
    plays: int
    views: int
    watch_seconds: float


class DashboardEarnings(BaseModel):
    amount_kobo: int
    currency: Literal["NGN"] = "NGN"


class DashboardDay(BaseModel):
    day: str
    views: int
    watch_seconds: float


class DashboardTitle(BaseModel):
    title_id: str
    title: str
    status: str
    plays: int
    views: int
    watch_seconds: float


class DashboardScene(BaseModel):
    title_id: str
    title: str
    episode_id: str | None
    episode_label: str | None
    start_sec: int
    end_sec: int
    reactions: int
    emoji: str


class ProducerDashboard(BaseModel):
    # "demo": seeded demonstration figures, not real viewing (shown labelled as such).
    source: Source
    # "own": the producer's own titles; "all": every title (staff).
    scope: Literal["own", "all"]
    days: int
    since: str
    until: str
    totals: DashboardTotals
    # Null until payments and payouts exist (P2, P3): "No earnings yet". Demo figures only.
    earnings: DashboardEarnings | None
    daily: list[DashboardDay]
    titles: list[DashboardTitle]
    scenes: list[DashboardScene]

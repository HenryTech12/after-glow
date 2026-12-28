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
    # Share of views whose play covered the stretch from 90% to 95% of the film; null with no
    # views (D-091).
    completion_rate: float | None
    # Twenty shares of views, one per twentieth of the film: how many played that part.
    retention: list[float]


class DashboardCountry(BaseModel):
    country: str
    name: str
    views: int


class DashboardCity(BaseModel):
    city: str
    country: str
    views: int


class DashboardPlaces(BaseModel):
    countries: list[DashboardCountry]
    # Cities with at least MIN_CITY_VIEWS views; the rest are counted in other_city_views.
    cities: list[DashboardCity]
    other_city_views: int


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
    # The producer's time zone (Settings), which the days and the period follow (D-091).
    timezone: str
    since: str
    until: str
    totals: DashboardTotals
    # Null until payments and payouts exist (P2, P3): "No earnings yet". Demo figures only.
    earnings: DashboardEarnings | None
    daily: list[DashboardDay]
    titles: list[DashboardTitle]
    places: DashboardPlaces
    # The busiest 10-second scenes of the period.
    scenes: list[DashboardScene]

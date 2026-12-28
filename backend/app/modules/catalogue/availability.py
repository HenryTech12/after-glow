"""Who may see a title, decided on the server (spec rule 8; D-067).

A title is available to a viewer when all of these hold, at the moment of the request:

1. it is published (or scheduled with its publish time passed);
2. it has a licence with a type, a source and proof (D-088), and the time is inside the
   licence window [starts_at, ends_at);
3. the viewer's territory is allowed (allow list, or not on the deny list);
4. the title's minimum age in the viewer's territory (its territory rating, else its default
   rating) is within the viewer's age ceiling (kids profiles; none for others).

`available` is the SQL form, for browse, search, home, facets and every list. `problem` is the
same rule for one title, naming which part failed, for title pages and (Increment 8) playback
authorisation. Both are tested against the same cases.
"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import ColumnElement, and_, exists, func, or_, select, true

from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import (
    Episode,
    Licence,
    LicenceTerritory,
    Title,
    TitleAgeRating,
)


def min_age_in(territory: str) -> ColumnElement[int]:
    own = (
        select(TitleAgeRating.min_age)
        .where(TitleAgeRating.title_id == Title.id, TitleAgeRating.territory == territory)
        .scalar_subquery()
    )
    return func.coalesce(own, Title.min_age)


def is_live(now: datetime) -> ColumnElement[bool]:
    return or_(
        Title.status == "published",
        and_(Title.status == "scheduled", Title.publish_at <= now),
    )


def episode_out(now: datetime) -> ColumnElement[bool]:
    """An episode viewers may open (D-079): published, or scheduled with its time passed.
    Drafts never show; a scheduled episode is listed as coming until then."""
    return or_(
        Episode.status == "published",
        and_(Episode.status == "scheduled", Episode.publish_at <= now),
    )


def episode_is_out(e: Episode, now: datetime) -> bool:
    return e.status == "published" or (
        e.status == "scheduled" and e.publish_at is not None and e.publish_at <= now
    )


def licensed(now: datetime) -> ColumnElement[bool]:
    """Needs `Licence` joined on the title."""
    return and_(
        Licence.licence_type.is_not(None),
        Licence.source != "",
        Licence.proof_url != "",
        Licence.starts_at <= now,
        Licence.ends_at > now,
    )


def in_territory(territory: str) -> ColumnElement[bool]:
    listed = exists().where(
        LicenceTerritory.title_id == Title.id, LicenceTerritory.country == territory
    )
    return or_(
        and_(Licence.territory_mode == "allow", listed),
        and_(Licence.territory_mode == "deny", ~listed),
    )


def within_ceiling(scope: Scope) -> ColumnElement[bool]:
    if scope.ceiling is None:
        return true()
    return min_age_in(scope.territory) <= scope.ceiling


def available(scope: Scope, now: datetime) -> ColumnElement[bool]:
    """The whole rule; the query must join `Licence` on `Title.id`."""
    return and_(is_live(now), licensed(now), in_territory(scope.territory), within_ceiling(scope))


@dataclass(frozen=True)
class Facts:
    """One title's facts that the rule reads."""

    status: str
    publish_at: datetime | None
    has_licence: bool
    licence_complete: bool
    starts_at: datetime | None
    ends_at: datetime | None
    territory_mode: str
    territories: frozenset[str]
    min_age: int


NOT_FOUND = "TITLE_NOT_FOUND"
NOT_IN_REGION = "TITLE_NOT_AVAILABLE_IN_REGION"
AGE_RESTRICTED = "TITLE_AGE_RESTRICTED"


def problem(f: Facts, scope: Scope, now: datetime) -> str | None:
    """None when available; else the error code. Unpublished, unlicensed, not yet started and
    expired titles do not exist for viewers (404); the other two say why (403)."""
    live = f.status == "published" or (
        f.status == "scheduled" and f.publish_at is not None and f.publish_at <= now
    )
    if not live or not f.has_licence or not f.licence_complete:
        return NOT_FOUND
    if f.starts_at is None or f.ends_at is None or not (f.starts_at <= now < f.ends_at):
        return NOT_FOUND
    listed = scope.territory in f.territories
    if listed != (f.territory_mode == "allow"):
        return NOT_IN_REGION
    if scope.ceiling is not None and f.min_age > scope.ceiling:
        return AGE_RESTRICTED
    return None

"""Premieres (D-112).

- GET    /premieres/{title}/access?party=   whether this viewer needs a ticket, holds one, and
                                            how many party seats are left
- GET    /studio/titles/{id}/premiere       the window, price and access hours (editors)
- PUT    /studio/titles/{id}/premiere       set them (audit-logged)
- DELETE /studio/titles/{id}/premiere       remove a premiere that hasn't sold a ticket
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response
from sqlalchemy import func, select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.auth.deps import CurrentViewer, SignedIn, require_roles
from app.modules.billing import prices
from app.modules.billing.models import Payment
from app.modules.billing.schemas import PremiereAccess, PremiereIn, PremiereOut
from app.modules.billing.service import ticket_out
from app.modules.catalogue import availability as rule
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.models import Title
from app.modules.catalogue.router import TitleKey, ViewerScope
from app.modules.premieres import service
from app.modules.premieres.models import Premiere

router = APIRouter(prefix=API_PREFIX, tags=["premieres"])

Editors = Annotated[SignedIn, require_roles("editor")]
TitleId = Annotated[str, Path(min_length=1, max_length=120)]


def premiere_out(p: Premiere, settings_rate_bp: int) -> PremiereOut:
    return PremiereOut(
        starts_at=p.starts_at,
        ends_at=p.ends_at,
        price_kobo=p.price_kobo,
        vat_kobo=prices.split(p.price_kobo, settings_rate_bp).vat_kobo,
        access_hours=p.access_hours,
        state=service.state_of(p, service.now()),
    )


@router.get("/premieres/{key}/access", response_model=PremiereAccess)
async def access(
    key: TitleKey,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    settings: AppSettings,
    response: Response,
    party: Annotated[str | None, Query(min_length=1, max_length=24)] = None,
) -> PremiereAccess:
    response.headers["Cache-Control"] = "no-store"
    title = await catalogue.find_title(db, key)
    at = service.now()
    if (
        title is None
        or rule.problem(await catalogue.facts(db, title, scope.territory), scope, at)
        == rule.NOT_FOUND
    ):
        raise AppError("TITLE_NOT_FOUND", "We couldn't find that title.", 404)
    p = await db.get(Premiere, title.id)
    if p is None or service.state_of(p, at) == "over":
        return PremiereAccess(
            premiere=premiere_out(p, prices.rate_bp(settings)) if p else None,
            needs_ticket=False,
            ticket=None,
            party_seats_left=None,
            can_buy=False,
            reason=None,
        )
    out = premiere_out(p, prices.rate_bp(settings))
    if viewer.user is None:
        return PremiereAccess(
            premiere=out,
            needs_ticket=True,
            ticket=None,
            party_seats_left=None,
            can_buy=False,
            reason="Sign in to get a ticket.",
        )
    held = await service.ticket(db, viewer.user.id, title.id, at)
    seats = None
    if party is not None and await service.party_of(db, party, viewer.user.id, title.id, at):
        seats = await service.seats_left(db, party)
    return PremiereAccess(
        premiere=out,
        needs_ticket=held is None,
        ticket=ticket_out(held, title) if held else None,
        party_seats_left=seats,
        can_buy=held is None,
        reason=None,
    )


async def _title(db: DbSession, title_id: str) -> Title:
    title = await db.get(Title, title_id)
    if title is None:
        raise AppError("TITLE_NOT_FOUND", "We couldn't find that title.", 404)
    return title


@router.get("/studio/titles/{title_id}/premiere", response_model=PremiereOut | None)
async def studio_get(
    title_id: TitleId, editor: Editors, db: DbSession, settings: AppSettings
) -> PremiereOut | None:
    await _title(db, title_id)
    p = await db.get(Premiere, title_id)
    return premiere_out(p, prices.rate_bp(settings)) if p else None


async def _sold(db: DbSession, title_id: str) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(Payment)
        .where(
            Payment.title_id == title_id,
            Payment.purpose.in_(("ticket", "party_tickets")),
            Payment.status == "success",
        )
    )
    return int(count or 0)


@router.put("/studio/titles/{title_id}/premiere", response_model=PremiereOut)
async def studio_put(
    title_id: TitleId, body: PremiereIn, editor: Editors, db: DbSession, settings: AppSettings
) -> PremiereOut:
    await _title(db, title_id)
    p = await db.get(Premiere, title_id, with_for_update=True)
    # Tickets sold: the window may grow and the price change for new buyers, but a buyer never
    # loses time they paid for.
    shrinks = p is not None and (
        body.starts_at > p.starts_at
        or body.ends_at < p.ends_at
        or body.access_hours < p.access_hours
    )
    if shrinks and await _sold(db, title_id):
        raise AppError(
            "PREMIERE_HAS_TICKETS",
            "Tickets are sold: the premiere can only start earlier, end later or give more hours.",
            409,
        )
    before = (
        {
            "starts_at": p.starts_at.isoformat(),
            "ends_at": p.ends_at.isoformat(),
            "price_kobo": p.price_kobo,
            "access_hours": p.access_hours,
        }
        if p
        else None
    )
    if p is None:
        p = Premiere(title_id=title_id)
        db.add(p)
    p.starts_at, p.ends_at = body.starts_at, body.ends_at
    p.price_kobo, p.access_hours = body.price_kobo, body.access_hours
    p.updated_by, p.updated_at = editor.user.id, service.now()
    await record(
        db,
        actor=editor.user.id,
        action="premiere.set",
        target_type="title",
        target_id=title_id,
        details={"before": before, "after": body.model_dump(mode="json")},
    )
    await db.commit()
    return premiere_out(p, prices.rate_bp(settings))


@router.delete("/studio/titles/{title_id}/premiere", status_code=204)
async def studio_delete(title_id: TitleId, editor: Editors, db: DbSession) -> Response:
    p = await db.get(Premiere, title_id, with_for_update=True)
    if p is None:
        raise AppError("PREMIERE_NOT_FOUND", "This title has no premiere.", 404)
    if await _sold(db, title_id):
        raise AppError(
            "PREMIERE_HAS_TICKETS", "Tickets are sold: end the premiere early instead.", 409
        )
    await db.delete(p)
    await record(
        db, actor=editor.user.id, action="premiere.removed", target_type="title", target_id=title_id
    )
    await db.commit()
    return Response(status_code=204)

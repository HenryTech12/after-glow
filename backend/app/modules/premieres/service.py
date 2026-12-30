"""Premieres (D-109): while a title's premiere runs, it plays only with a ticket.

- A ticket is a one-time payment for one account. It lasts the premiere's `access_hours`
  (e.g. 48 h) from purchase, or from the premiere's start if bought before it opens. It works
  in the account's own player and in any watch party for the title.
- In a watch party every member needs a ticket. The host may buy seats for the party in one
  payment: a member without a ticket takes a seat when they start the film in that party,
  until the seats run out. A seat is a ticket like any other once taken.
- Before the premiere opens, the title doesn't play at all; when it ends, the title plays as
  usual (free or Premium, by its licence).

Every check is here, on the server, at each playback start and heartbeat.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.billing.models import Payment
from app.modules.parties.models import Party, PartyMember
from app.modules.premieres.models import PartyTicketPack, Premiere, PremiereTicket
from app.modules.protection.models import PremiereBlock
from app.modules.users.models import User


def now() -> datetime:
    return datetime.now(UTC)


def state_of(p: Premiere, at: datetime) -> str:
    if at < p.starts_at:
        return "upcoming"
    if at < p.ends_at:
        return "live"
    return "over"


def window_for(p: Premiere, bought: datetime) -> tuple[datetime, datetime]:
    starts = max(bought, p.starts_at)
    return starts, starts + timedelta(hours=p.access_hours)


async def ticket(
    db: AsyncSession, user_id: uuid.UUID, title_id: str, at: datetime
) -> PremiereTicket | None:
    row: PremiereTicket | None = await db.scalar(
        select(PremiereTicket)
        .where(
            PremiereTicket.user_id == user_id,
            PremiereTicket.title_id == title_id,
            PremiereTicket.revoked_at.is_(None),
            PremiereTicket.ends_at > at,
        )
        .order_by(PremiereTicket.ends_at.desc())
        .limit(1)
    )
    return row


async def party_of(
    db: AsyncSession, party_id: str, user_id: uuid.UUID, title_id: str, at: datetime
) -> Party | None:
    """The party, if this account is a joined member and it shows this title and is not over."""
    party = await db.get(Party, party_id) if len(party_id) <= 24 else None
    if (
        party is None
        or party.title_id != title_id
        or party.ended_at is not None
        or party.cancelled_at is not None
        or party.expires_at <= at
    ):
        return None
    member = await db.scalar(
        select(PartyMember.user_id).where(
            PartyMember.party_id == party_id,
            PartyMember.user_id == user_id,
            PartyMember.status == "joined",
        )
    )
    return party if member is not None else None


async def seats_left(db: AsyncSession, party_id: str, *, lock: bool = False) -> int:
    query = select(PartyTicketPack).where(PartyTicketPack.party_id == party_id)
    if lock:
        query = query.with_for_update()
    packs = list(await db.scalars(query))
    if not packs:
        return 0
    used = await db.scalar(
        select(func.count())
        .select_from(PremiereTicket)
        .where(PremiereTicket.pack_id.in_([p.id for p in packs]))
    )
    return sum(p.seats for p in packs) - int(used or 0)


async def _pack_with_seat(db: AsyncSession, party_id: str) -> PartyTicketPack:
    """The oldest of the party's packs (already locked) that still has a seat."""
    packs = list(
        await db.scalars(
            select(PartyTicketPack)
            .where(PartyTicketPack.party_id == party_id)
            .order_by(PartyTicketPack.created_at)
        )
    )
    for p in packs:
        used = await db.scalar(
            select(func.count()).select_from(PremiereTicket).where(PremiereTicket.pack_id == p.id)
        )
        if int(used or 0) < p.seats:
            return p
    raise AppError("PREMIERE_TICKET_REQUIRED", "The party's tickets are all taken.", 403)


@dataclass(frozen=True)
class Gate:
    premiere: Premiere | None
    ticket: PremiereTicket | None


async def blocked(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Barred from premieres by an admin (D-123), e.g. after a leak traced to the account."""
    return await db.get(PremiereBlock, user_id) is not None


async def refuse_blocked(db: AsyncSession, user_id: uuid.UUID) -> None:
    if await blocked(db, user_id):
        raise AppError(
            "PREMIERE_BLOCKED",
            "This account can't watch premieres. Contact support if you think this is a mistake.",
            403,
        )


async def check(
    db: AsyncSession, user: User | None, title_id: str, party_id: str | None, at: datetime
) -> Gate:
    """Whether this viewer may play the title now, as far as its premiere goes. Takes a party
    seat when that is what lets them in. Raises the reason otherwise."""
    p = await db.get(Premiere, title_id)
    if p is None or state_of(p, at) == "over":
        return Gate(p, None)
    if state_of(p, at) == "upcoming":
        raise AppError(
            "PREMIERE_NOT_STARTED",
            "This premiere hasn't opened yet.",
            403,
            details={"starts_at": p.starts_at.isoformat()},
        )
    if user is None:
        raise AppError(
            "PREMIERE_TICKET_REQUIRED", "Sign in and get a ticket to watch the premiere.", 403
        )
    await refuse_blocked(db, user.id)
    held = await ticket(db, user.id, title_id, at)
    if held is not None:
        return Gate(p, held)
    if (
        party_id is not None
        and await party_of(db, party_id, user.id, title_id, at) is not None
        and await seats_left(db, party_id, lock=True) > 0
    ):
        pack = await _pack_with_seat(db, party_id)
        starts, ends = window_for(p, at)
        seat = PremiereTicket(
            user_id=user.id,
            title_id=title_id,
            source="party",
            pack_id=pack.id,
            payment_id=pack.payment_id,
            starts_at=starts,
            ends_at=ends,
        )
        db.add(seat)
        await db.flush()
        return Gate(p, seat)
    raise AppError(
        "PREMIERE_TICKET_REQUIRED",
        "You need a ticket to watch this premiere.",
        403,
        details={"price_kobo": p.price_kobo, "access_hours": p.access_hours},
    )


def issue(db: AsyncSession, p: Premiere, payment: Payment) -> PremiereTicket:
    assert payment.user_id is not None
    assert payment.title_id is not None
    starts, ends = window_for(p, payment.paid_at or now())
    row = PremiereTicket(
        user_id=payment.user_id,
        title_id=payment.title_id,
        source="purchase",
        payment_id=payment.id,
        starts_at=starts,
        ends_at=ends,
    )
    db.add(row)
    return row


def pack(db: AsyncSession, payment: Payment) -> PartyTicketPack:
    assert payment.party_id is not None
    assert payment.title_id is not None
    assert payment.seats is not None
    row = PartyTicketPack(
        party_id=payment.party_id,
        title_id=payment.title_id,
        payment_id=payment.id,
        seats=payment.seats,
    )
    db.add(row)
    return row


async def revoke_for(db: AsyncSession, payment_id: uuid.UUID, at: datetime) -> int:
    """Ends every ticket a refunded payment bought (its own, or its party seats)."""
    rows = list(
        await db.scalars(
            select(PremiereTicket).where(
                PremiereTicket.payment_id == payment_id, PremiereTicket.revoked_at.is_(None)
            )
        )
    )
    for row in rows:
        row.revoked_at = at
    packs = list(
        await db.scalars(select(PartyTicketPack).where(PartyTicketPack.payment_id == payment_id))
    )
    for p in packs:
        # No more seats from a refunded pack: shrink it to the seats already taken.
        taken = await db.scalar(
            select(func.count()).select_from(PremiereTicket).where(PremiereTicket.pack_id == p.id)
        )
        if taken:
            p.seats = int(taken)
        else:
            await db.delete(p)
    return len(rows)

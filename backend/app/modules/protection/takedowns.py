"""Piracy reports and takedown cases (D-124).

One case per pirated copy: a title and a normalised link. Viewers report copies, producers
request takedowns of their own titles, the monitor proposes suspects (D-126) and staff open
cases; all of them land on the same case. Staff move a case through its statuses (new,
reviewing, notice sent, removed, rejected, dismissed) with dates and a history. Nothing is
filed with a platform automatically: staff send the notice drafts (D-125) themselves.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import Select, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.catalogue.models import Licence, Title
from app.modules.catalogue.service import decode_cursor, encode_cursor
from app.modules.protection import links, notices
from app.modules.protection.models import (
    CASE_STATUSES,
    CLOSED_STATUSES,
    PiracyReport,
    TakedownCase,
    TakedownEvent,
)
from app.modules.protection.schemas import (
    NoticeOut,
    TakedownCaseOut,
    TakedownDetailOut,
    TakedownEventOut,
    TakedownPage,
)
from app.modules.users.models import User


def _now() -> datetime:
    return datetime.now(UTC)


def case_out(case: TakedownCase, title: str) -> TakedownCaseOut:
    return TakedownCaseOut(
        id=str(case.id),
        title_id=case.title_id,
        title=title,
        platform=case.platform,
        url=case.url,
        status=case.status,
        source=case.source,
        reports=case.reports,
        created_at=case.created_at,
        updated_at=case.updated_at,
        notice_sent_at=case.notice_sent_at,
        removed_at=case.removed_at,
        closed_at=case.closed_at,
    )


async def _title(db: AsyncSession, title_id: str, *, published: bool) -> Title:
    title = await db.get(Title, title_id)
    if title is None or (published and title.status != "published"):
        raise AppError("TITLE_NOT_FOUND", "No such title.", 404)
    return title


async def open_case(
    db: AsyncSession,
    *,
    title_id: str,
    url: str,
    platform: str | None,
    source: str,
    actor: uuid.UUID | None,
    note: str = "",
) -> tuple[TakedownCase, bool]:
    """The case for this copy, opened if new. Flushed, not committed. Returns (case, created).
    A case that was closed is reopened when the copy is reported again."""
    url = links.clean(url)
    key = links.key_of(url)
    case = await db.scalar(
        select(TakedownCase)
        .where(TakedownCase.title_id == title_id, TakedownCase.url_key == key)
        .with_for_update()
    )
    at = _now()
    if case is not None:
        # A removed copy reported again is back up: the case reopens. One that staff rejected
        # or dismissed stays closed; the new report is still recorded on it.
        if case.status == "removed":
            case.status, case.closed_at = "new", None
            db.add(
                TakedownEvent(
                    case_id=case.id,
                    kind="status",
                    status="new",
                    note="Reported again after it was removed",
                    actor_id=actor,
                    at=at,
                )
            )
        case.updated_at = at
        return case, False
    case = TakedownCase(
        title_id=title_id,
        platform=platform or links.platform_of(url),
        url=url,
        url_key=key,
        status="new",
        source=source,
        reports=0,
        requested_by=actor if source == "producer" else None,
        created_at=at,
        updated_at=at,
    )
    db.add(case)
    await db.flush()
    db.add(TakedownEvent(case_id=case.id, kind="opened", note=note, actor_id=actor, at=at))
    return case, True


async def report(
    db: AsyncSession, user: User, title_id: str, url: str, platform: str | None, note: str
) -> str:
    """A viewer's "Report a pirated copy". One report per account per copy counts."""
    await _title(db, title_id, published=True)
    case, _ = await open_case(
        db, title_id=title_id, url=url, platform=platform, source="viewer", actor=None
    )
    already = await db.scalar(
        select(PiracyReport.id).where(
            PiracyReport.case_id == case.id, PiracyReport.reporter_id == user.id
        )
    )
    if already is None:
        db.add(PiracyReport(case_id=case.id, reporter_id=user.id, note=note))
        case.reports += 1
        # The reporter is not named in the history producers can read.
        db.add(TakedownEvent(case_id=case.id, kind="reported", note=note, at=_now()))
    await db.commit()
    return case.platform


async def request(
    db: AsyncSession,
    user: User,
    staff: bool,
    title_id: str,
    url: str,
    platform: str | None,
    note: str,
) -> TakedownCaseOut:
    """A producer's takedown request for one of their titles, or staff opening a case."""
    title = await _title(db, title_id, published=False)
    if not staff and title.submitted_by != user.id:
        raise AppError("TITLE_NOT_FOUND", "No such title.", 404)
    case, created = await open_case(
        db,
        title_id=title_id,
        url=url,
        platform=platform,
        source="staff" if staff else "producer",
        actor=user.id,
        note=note,
    )
    if not created and note:
        db.add(TakedownEvent(case_id=case.id, kind="note", note=note, actor_id=user.id))
    await record(
        db,
        actor=user.id,
        action="takedown.request",
        target_type="takedown_case",
        target_id=str(case.id),
        details={"title_id": title_id, "platform": case.platform, "created": created},
    )
    await db.commit()
    return case_out(case, title.title)


def _scope(query: Select, user: User, staff: bool) -> Select:  # type: ignore[type-arg]
    if staff:
        return query
    return query.where(Title.submitted_by == user.id)


async def page(
    db: AsyncSession,
    user: User,
    staff: bool,
    *,
    status: str | None,
    platform: str | None,
    title_id: str | None,
    open_only: bool,
    cursor: str | None,
    limit: int,
) -> TakedownPage:
    base = select(TakedownCase, Title.title).join(Title, Title.id == TakedownCase.title_id)
    base = _scope(base, user, staff)
    if platform:
        base = base.where(TakedownCase.platform == platform)
    if title_id:
        base = base.where(TakedownCase.title_id == title_id)
    counted = select(TakedownCase.status, func.count()).join(
        Title, Title.id == TakedownCase.title_id
    )
    counted = _scope(counted, user, staff)
    if platform:
        counted = counted.where(TakedownCase.platform == platform)
    if title_id:
        counted = counted.where(TakedownCase.title_id == title_id)
    counts = {s: 0 for s in CASE_STATUSES}
    for s, n in (await db.execute(counted.group_by(TakedownCase.status))).all():
        counts[s] = int(n)
    query = base
    if status:
        query = query.where(TakedownCase.status == status)
    elif open_only:
        query = query.where(TakedownCase.status.not_in(CLOSED_STATUSES))
    if cursor:
        at, cid = decode_cursor(cursor, 2)
        query = query.where(
            tuple_(TakedownCase.updated_at, TakedownCase.id)
            < (datetime.fromisoformat(str(at)), uuid.UUID(str(cid)))
        )
    rows = (
        await db.execute(
            query.order_by(TakedownCase.updated_at.desc(), TakedownCase.id.desc()).limit(limit + 1)
        )
    ).all()
    items = [case_out(c, t) for c, t in rows[:limit]]
    last = rows[limit - 1][0] if len(rows) > limit else None
    return TakedownPage(
        items=items,
        next_cursor=encode_cursor([last.updated_at.isoformat(), str(last.id)]) if last else None,
        counts=counts,
    )


async def _case(
    db: AsyncSession, user: User, staff: bool, case_id: str
) -> tuple[TakedownCase, Title]:
    try:
        key = uuid.UUID(case_id)
    except ValueError:
        key = None
    case = await db.get(TakedownCase, key) if key else None
    title = await db.get(Title, case.title_id) if case else None
    if case is None or title is None or (not staff and title.submitted_by != user.id):
        raise AppError("TAKEDOWN_NOT_FOUND", "No such case.", 404)
    return case, title


async def detail(db: AsyncSession, user: User, staff: bool, case_id: str) -> TakedownDetailOut:
    case, title = await _case(db, user, staff, case_id)
    rows = (
        await db.execute(
            select(TakedownEvent, User.display_name)
            .outerjoin(User, User.id == TakedownEvent.actor_id)
            .where(TakedownEvent.case_id == case.id)
            .order_by(TakedownEvent.at, TakedownEvent.id)
        )
    ).all()
    events = [
        TakedownEventOut(
            kind=e.kind,
            status=e.status,
            note=e.note,
            actor=name,
            at=e.at,
        )
        for e, name in rows
    ]
    return TakedownDetailOut(
        **case_out(case, title.title).model_dump(), events=events, can_manage=staff
    )


async def set_status(
    db: AsyncSession, actor: User, case_id: str, status: str, note: str
) -> TakedownDetailOut:
    case, _title_row = await _case(db, actor, True, case_id)
    if case.status != status:
        at = _now()
        if status == "notice_sent" and case.notice_sent_at is None:
            case.notice_sent_at = at
        if status == "removed":
            case.removed_at = at
        case.closed_at = at if status in CLOSED_STATUSES else None
        before, case.status, case.updated_at = case.status, status, at
        db.add(
            TakedownEvent(
                case_id=case.id, kind="status", status=status, note=note, actor_id=actor.id, at=at
            )
        )
        await record(
            db,
            actor=actor.id,
            action="takedown.status",
            target_type="takedown_case",
            target_id=str(case.id),
            details={"from": before, "to": status},
        )
        await db.commit()
    return await detail(db, actor, True, case_id)


async def add_note(
    db: AsyncSession, user: User, staff: bool, case_id: str, note: str
) -> TakedownDetailOut:
    case, _title_row = await _case(db, user, staff, case_id)
    at = _now()
    db.add(TakedownEvent(case_id=case.id, kind="note", note=note, actor_id=user.id, at=at))
    case.updated_at = at
    await db.commit()
    return await detail(db, user, staff, case_id)


async def notice(db: AsyncSession, settings: Settings, user: User, case_id: str) -> NoticeOut:
    case, title = await _case(db, user, True, case_id)
    licence = await db.get(Licence, title.id)
    return notices.render(settings, case, title, licence, _now())


async def mark_notice_copied(db: AsyncSession, user: User, case_id: str) -> None:
    """Staff copied a notice draft: noted in the case history (it is not sent from here)."""
    case, _title_row = await _case(db, user, True, case_id)
    db.add(
        TakedownEvent(case_id=case.id, kind="notice", note="Notice draft copied", actor_id=user.id)
    )
    await db.commit()

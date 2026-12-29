"""Producer onboarding (P1).

- The open call (D-101): anyone with a verified account applies to put their films on the
  service. An editor reads the application (with a private screener link if given), approves
  it, and the applicant becomes a creator: they can then make titles in the Studio and upload.
  Or the editor declines it with a reason the applicant sees; they may apply again later.
- The online licence (D-102, D-103): before a creator sends a title to review they accept the
  non-exclusive licence for it, with the Schedule's terms and the music-rights and
  cast-consent declarations. The acceptance stores the exact text and its hash, and fills the
  title's licence record (type, owner, source, proof, window, territories, optional rights);
  publishing stays an editor's decision.
- The revenue share (D-105): an editor may set the share offered for a producer's title, and
  the day it starts, before the producer accepts (default PRODUCER_REVENUE_SHARE_PCT from the
  day of acceptance). The producer sees it in the Schedule; the acceptance records both.
"""

import uuid
from datetime import UTC, date, datetime

from redis.asyncio import Redis
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.admin.models import UserRole
from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Licence, LicenceTerritory, Title
from app.modules.email.service import Enqueue
from app.modules.notifications.service import Notice, send
from app.modules.onboarding import agreement as text
from app.modules.onboarding.models import LicenceAcceptance, ProducerApplication, RevenueTerms
from app.modules.onboarding.schemas import (
    AcceptanceIn,
    AcceptanceOut,
    AgreementOut,
    ApplicationIn,
    ApplicationOut,
    ApplicationQueue,
    MusicTrack,
    MyApplication,
    QueuedApplication,
    RevenueTermsIn,
    RevenueTermsOut,
    TitleAgreement,
)
from app.modules.users.models import User

APPLY_LIMIT = Limit("producer-apply", 5, 30 * 24 * 60 * 60)
ACCEPT_LIMIT = Limit("licence-accept", 20, 24 * 60 * 60)
QUEUE_LIMIT = 100
EDITABLE = ("draft", "in_review")
MUSIC = {
    "original": "all original, owned by the Licensor",
    "licensed": "licensed for streaming",
    "mixed": "original and licensed",
    "none": "no music",
}


def _out(row: ProducerApplication) -> ApplicationOut:
    return ApplicationOut(
        id=str(row.id),
        status=row.status,
        legal_name=row.legal_name,
        company=row.company,
        applicant_role=row.applicant_role,
        country=row.country,
        phone=row.phone,
        website=row.website,
        film_title=row.film_title,
        film_kind=row.film_kind,
        film_year=row.film_year,
        film_language=row.film_language,
        synopsis=row.synopsis,
        screener_url=row.screener_url,
        rights_statement=row.rights_statement,
        note=row.note,
        created_at=row.created_at,
        decided_at=row.decided_at,
        decline_reason=row.decline_reason,
    )


async def _is_creator(db: AsyncSession, user_id: uuid.UUID) -> bool:
    found = await db.scalar(
        select(func.count())
        .select_from(UserRole)
        .where(UserRole.user_id == user_id, UserRole.role.in_(("creator", "editor", "admin")))
    )
    return bool(found)


async def mine(db: AsyncSession, user_id: uuid.UUID) -> MyApplication:
    latest = (
        await db.scalars(
            select(ProducerApplication)
            .where(ProducerApplication.user_id == user_id)
            .order_by(ProducerApplication.created_at.desc())
            .limit(1)
        )
    ).first()
    creator = await _is_creator(db, user_id)
    return MyApplication(
        application=_out(latest) if latest else None,
        is_creator=creator,
        can_apply=not creator and (latest is None or latest.status != "pending"),
    )


async def apply(db: AsyncSession, redis: Redis, user: User, body: ApplicationIn) -> ApplicationOut:
    if not body.confirmed:
        raise AppError("VALIDATION_ERROR", "Confirm that what you wrote is true.", 422)
    if user.email_verified_at is None:
        raise AppError(
            "EMAIL_NOT_VERIFIED", "Verify your email first, so we can reply to you.", 403
        )
    if await _is_creator(db, user.id):
        raise AppError("ALREADY_CREATOR", "You can already submit films: open the Studio.", 409)
    await enforce(
        redis,
        APPLY_LIMIT,
        str(user.id),
        "You have applied several times this month. Try again later.",
    )
    row = ProducerApplication(
        user_id=user.id,
        legal_name=body.legal_name,
        company=body.company,
        applicant_role=body.applicant_role,
        country=body.country,
        phone=body.phone,
        website=body.website,
        film_title=body.film_title,
        film_kind=body.film_kind,
        film_year=body.film_year,
        film_language=body.film_language.strip().lower(),
        synopsis=body.synopsis.strip(),
        screener_url=body.screener_url,
        rights_statement=body.rights_statement,
        note=body.note.strip(),
    )
    db.add(row)
    try:
        await db.flush()
    except Exception as error:  # the partial unique index: one pending application
        await db.rollback()
        if "uq_producer_applications_pending" in str(error):
            raise AppError(
                "APPLICATION_PENDING", "Your application is being read: we'll reply soon.", 409
            ) from error
        raise
    await record(
        db,
        actor=user.id,
        action="producer.applied",
        target_type="producer_application",
        target_id=str(row.id),
        details={"film_kind": row.film_kind, "country": row.country},
    )
    await db.commit()
    await db.refresh(row)
    return _out(row)


async def withdraw(db: AsyncSession, user_id: uuid.UUID, application_id: uuid.UUID) -> None:
    row = await db.get(ProducerApplication, application_id)
    if row is None or row.user_id != user_id:
        raise AppError("APPLICATION_NOT_FOUND", "That application was not found.", 404)
    if row.status != "pending":
        raise AppError("STATUS_CONFLICT", "Only an application being read can be withdrawn.", 409)
    row.status = "withdrawn"
    row.decided_at = datetime.now(UTC)
    await record(
        db,
        actor=user_id,
        action="producer.withdrew",
        target_type="producer_application",
        target_id=str(row.id),
    )
    await db.commit()


async def queue(db: AsyncSession, status: str) -> ApplicationQueue:
    rows = (
        await db.execute(
            select(ProducerApplication, User.email, User.display_name)
            .join(User, User.id == ProducerApplication.user_id)
            .where(ProducerApplication.status == status)
            .order_by(
                ProducerApplication.created_at.asc()
                if status == "pending"
                else ProducerApplication.decided_at.desc()
            )
            .limit(QUEUE_LIMIT)
        )
    ).all()
    users = [r[0].user_id for r in rows]
    earlier: dict[uuid.UUID, int] = {}
    if users:
        counted = await db.execute(
            select(ProducerApplication.user_id, func.count())
            .where(ProducerApplication.user_id.in_(users))
            .group_by(ProducerApplication.user_id)
        )
        earlier = {uid: n - 1 for uid, n in counted.all()}
    pending = await db.scalar(
        select(func.count())
        .select_from(ProducerApplication)
        .where(ProducerApplication.status == "pending")
    )
    return ApplicationQueue(
        items=[
            QueuedApplication(
                **_out(app).model_dump(),
                account_email=email,
                account_name=name,
                earlier=earlier.get(app.user_id, 0),
            )
            for app, email, name in rows
        ],
        pending=int(pending or 0),
    )


async def _pending(db: AsyncSession, application_id: uuid.UUID) -> ProducerApplication:
    row = (
        await db.scalars(
            select(ProducerApplication)
            .where(ProducerApplication.id == application_id)
            .with_for_update()
        )
    ).first()
    if row is None:
        raise AppError("APPLICATION_NOT_FOUND", "That application was not found.", 404)
    if row.status != "pending":
        raise AppError("STATUS_CONFLICT", f"This application is already {row.status}.", 409)
    return row


async def approve(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    editor: uuid.UUID,
    application_id: uuid.UUID,
) -> ApplicationOut:
    row = await _pending(db, application_id)
    at = datetime.now(UTC)
    row.status = "approved"
    row.decided_by = editor
    row.decided_at = at
    await db.execute(
        insert(UserRole)
        .values(user_id=row.user_id, role="creator", granted_by=editor)
        .on_conflict_do_nothing()
    )
    await record(
        db,
        actor=editor,
        action="producer.approved",
        target_type="producer_application",
        target_id=str(row.id),
        details={"user_id": str(row.user_id), "role": "creator"},
    )
    await db.commit()
    await send(
        db,
        settings,
        enqueue,
        [
            Notice(
                user_id=row.user_id,
                kind="producer_approved",
                key=f"producer_approved:{row.id}",
                title="Welcome to the Studio",
                body=f"Your application for {row.film_title} is approved. Add your film now.",
                href="/studio/titles",
                email="producer_approved",
                context={"title": row.film_title},
                priority="bulk",
            )
        ],
    )
    await db.refresh(row)
    return _out(row)


async def decline(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    editor: uuid.UUID,
    application_id: uuid.UUID,
    reason: str,
) -> ApplicationOut:
    words = " ".join(reason.split())
    if len(words) < 2:
        raise AppError("VALIDATION_ERROR", "Say why, in a few words.", 422)
    row = await _pending(db, application_id)
    row.status = "declined"
    row.decided_by = editor
    row.decided_at = datetime.now(UTC)
    row.decline_reason = words
    await record(
        db,
        actor=editor,
        action="producer.declined",
        target_type="producer_application",
        target_id=str(row.id),
        details={"user_id": str(row.user_id)},
    )
    await db.commit()
    await send(
        db,
        settings,
        enqueue,
        [
            Notice(
                user_id=row.user_id,
                kind="producer_declined",
                key=f"producer_declined:{row.id}",
                title="About your application",
                body=words,
                href="/submit",
                email="producer_declined",
                context={"title": row.film_title, "reason": words},
                priority="bulk",
            )
        ],
    )
    await db.refresh(row)
    return _out(row)


# ---- The online licence ---------------------------------------------------------------------


def agreement_out(settings: Settings, agreement: text.Agreement = text.CURRENT) -> AgreementOut:
    return AgreementOut(
        version=agreement.version,
        placeholder=agreement.placeholder,
        notice=text.PLACEHOLDER_NOTICE if agreement.placeholder else "",
        heading=agreement.heading,
        body=agreement.body.format(brand=settings.brand_name),
    )


def _ends(row: LicenceAcceptance) -> datetime:
    at = row.accepted_at
    try:
        return at.replace(year=at.year + row.term_years)
    except ValueError:  # 29 February
        return at.replace(year=at.year + row.term_years, day=28)


def acceptance_out(row: LicenceAcceptance) -> AcceptanceOut:
    return AcceptanceOut(
        id=str(row.id),
        agreement_version=row.agreement_version,
        placeholder=row.placeholder,
        text=row.text,
        text_sha256=row.text_sha256,
        licensor=row.licensor,
        signer_name=row.signer_name,
        signer_capacity=row.signer_capacity,
        territory_mode=row.territory_mode,
        territories=list(row.territories),
        term_years=row.term_years,
        downloads=row.downloads,
        clips=row.clips,
        guest_playback=row.guest_playback,
        translation=row.translation,
        music_basis=row.music_basis,
        music_tracks=[MusicTrack(**t) for t in row.music_tracks],
        cast_consent=row.cast_consent,
        minors=row.minors,
        guardian_consent=row.guardian_consent,
        revenue_share_pct=row.revenue_share_bp / 100,
        revenue_effective_from=row.revenue_effective_from,
        accepted_at=row.accepted_at,
        ends_at=_ends(row),
    )


async def current_acceptance(db: AsyncSession, title_id: str) -> LicenceAcceptance | None:
    return (
        await db.scalars(
            select(LicenceAcceptance).where(
                LicenceAcceptance.title_id == title_id, LicenceAcceptance.superseded_at.is_(None)
            )
        )
    ).first()


class Offer:
    """The revenue terms offered for a title: an editor's, or the default."""

    def __init__(self, share_bp: int, effective_from: date | None, default: bool) -> None:
        self.share_bp = share_bp
        self.effective_from = effective_from
        self.default = default

    def effective_on(self, accepted: date) -> date:
        """The day the share starts for an acceptance on `accepted`: the offered day, or the
        day of acceptance if that is later (no share before the licence exists)."""
        return max(self.effective_from, accepted) if self.effective_from else accepted


def _bp(pct: float) -> int:
    return round(pct * 100)


async def offer(db: AsyncSession, settings: Settings, title_id: str) -> Offer:
    row = await db.get(RevenueTerms, title_id)
    if row is None:
        return Offer(_bp(settings.producer_revenue_share_pct), None, True)
    return Offer(row.share_bp, row.effective_from, False)


def status_of(row: LicenceAcceptance | None, terms: RevenueTerms | None) -> str:
    """none, current, or outdated: the text changed, or an editor set terms the acceptance did
    not agree to. With no editor's terms, the share accepted stands even if the default
    setting changes later."""
    if row is None:
        return "none"
    if row.agreement_version != text.CURRENT.version:
        return "outdated"
    if terms is not None:
        offered = Offer(terms.share_bp, terms.effective_from, False)
        agreed = (row.revenue_share_bp, row.revenue_effective_from)
        if agreed != (offered.share_bp, offered.effective_on(row.accepted_at.date())):
            return "outdated"
    return "current"


async def title_agreement(
    db: AsyncSession, settings: Settings, title: Title, editor: bool = False
) -> TitleAgreement:
    row = await current_acceptance(db, title.id)
    terms = await offer(db, settings, title.id)
    producer = title.submitted_by is not None
    return TitleAgreement(
        status=status_of(row, await db.get(RevenueTerms, title.id)),
        required=producer,
        agreement=agreement_out(settings),
        acceptance=acceptance_out(row) if row else None,
        terms=RevenueTermsOut(
            share_pct=terms.share_bp / 100,
            effective_from=terms.effective_from,
            default=terms.default,
            can_edit=editor and producer and title.status in EDITABLE,
        ),
    )


async def review_blocker(db: AsyncSession, title: Title) -> str | None:
    """Why a creator's title can't go to review yet, or None."""
    if title.submitted_by is None:
        return None
    row = await current_acceptance(db, title.id)
    state = status_of(row, await db.get(RevenueTerms, title.id))
    if state == "none":
        return "Accept the licence for this title first (Licence tab)."
    if state == "outdated":
        assert row is not None
        if row.agreement_version != text.CURRENT.version:
            return "The licence text has changed: accept the new version first (Licence tab)."
        return "The revenue terms have changed: accept the licence again (Licence tab)."
    return None


async def set_terms(
    db: AsyncSession,
    settings: Settings,
    editor: uuid.UUID,
    title: Title,
    body: RevenueTermsIn,
) -> TitleAgreement:
    if title.submitted_by is None:
        raise AppError("STATUS_CONFLICT", "Revenue terms are for titles a producer submitted.", 409)
    if title.status not in EDITABLE:
        raise AppError(
            "STATUS_CONFLICT", "The terms can change only while the title is not out.", 409
        )
    before = await offer(db, settings, title.id)
    share_bp = _bp(body.share_pct)
    row = await db.get(RevenueTerms, title.id)
    if row is None:
        row = RevenueTerms(title_id=title.id)
        db.add(row)
    row.share_bp = share_bp
    row.effective_from = body.effective_from
    row.updated_by = editor
    row.updated_at = datetime.now(UTC)
    await record(
        db,
        actor=editor,
        action="licence.terms_set",
        target_type="title",
        target_id=title.id,
        details={
            "share_bp": share_bp,
            "effective_from": body.effective_from.isoformat() if body.effective_from else None,
            "was_share_bp": before.share_bp,
            "was_effective_from": (
                before.effective_from.isoformat() if before.effective_from else None
            ),
        },
    )
    await db.commit()
    return await title_agreement(db, settings, title, editor=True)


def _territory_words(body: AcceptanceIn) -> str:
    if body.territory_mode == "worldwide":
        return "worldwide"
    return ", ".join(sorted(set(body.territories)))


def _music_words(body: AcceptanceIn) -> str:
    words = MUSIC[body.music_basis]
    if body.music_tracks:
        tracks = "; ".join(
            f"“{t.title}” ({t.rights_holder}{', ' + t.licence if t.licence else ''})"
            for t in body.music_tracks
        )
        words += f". Licensed tracks: {tracks}"
    return words


def _cast_words(body: AcceptanceIn) -> str:
    words = "every identifiable performer agreed in writing"
    if body.minors:
        words += "; performers under 18, with a parent's or guardian's written consent"
    return words


async def accept(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    actor: uuid.UUID,
    title: Title,
    body: AcceptanceIn,
    ip: str,
    user_agent: str,
) -> TitleAgreement:
    if title.submitted_by != actor:
        raise AppError(
            "STUDIO_FORBIDDEN", "Only the producer who submitted this title can accept.", 403
        )
    if title.status not in EDITABLE:
        raise AppError(
            "STATUS_CONFLICT", "The licence can change only while the title is not out.", 409
        )
    if body.agreement_version != text.CURRENT.version:
        raise AppError(
            "AGREEMENT_CHANGED",
            "The licence text has changed since you opened it. Read the new version.",
            409,
        )
    terms = await offer(db, settings, title.id)
    if (_bp(body.revenue_share_pct), body.effective_from) != (terms.share_bp, terms.effective_from):
        raise AppError(
            "AGREEMENT_CHANGED",
            "The revenue terms have changed since you opened the licence. Read them again.",
            409,
        )
    await enforce(redis, ACCEPT_LIMIT, str(actor), "Too many acceptances today. Try tomorrow.")
    at = datetime.now(UTC).replace(microsecond=0)
    effective = terms.effective_on(at.date())
    schedule = text.Schedule(
        title=title.title,
        licensor=body.licensor,
        signer_name=body.signer_name,
        signer_capacity=body.signer_capacity,
        territory=_territory_words(body),
        term_years=body.term_years,
        downloads=body.downloads,
        clips=body.clips,
        guest_playback=body.guest_playback,
        translation=body.translation,
        music=_music_words(body),
        cast=_cast_words(body),
        revenue_share=text.percent(terms.share_bp),
        effective_from=effective.isoformat(),
    )
    shown = text.render(text.CURRENT, settings.brand_name, schedule, at)
    await db.execute(
        update(LicenceAcceptance)
        .where(LicenceAcceptance.title_id == title.id, LicenceAcceptance.superseded_at.is_(None))
        .values(superseded_at=at)
    )
    row = LicenceAcceptance(
        title_id=title.id,
        user_id=actor,
        agreement_version=text.CURRENT.version,
        placeholder=text.CURRENT.placeholder,
        text=shown,
        text_sha256=text.digest(shown),
        licensor=body.licensor,
        signer_name=body.signer_name,
        signer_capacity=body.signer_capacity,
        territory_mode=body.territory_mode,
        territories=sorted(set(body.territories)) if body.territory_mode == "countries" else [],
        term_years=body.term_years,
        downloads=body.downloads,
        clips=body.clips,
        guest_playback=body.guest_playback,
        translation=body.translation,
        music_basis=body.music_basis,
        music_tracks=[t.model_dump() for t in body.music_tracks],
        cast_consent=body.cast_consent,
        minors=body.minors,
        guardian_consent=body.guardian_consent,
        revenue_share_bp=terms.share_bp,
        revenue_effective_from=effective,
        ip=ip[:45],
        user_agent=user_agent[:300],
        accepted_at=at,
    )
    db.add(row)
    await db.flush()
    # The licence record follows the acceptance; editors can still narrow it before publishing.
    licence = await db.get(Licence, title.id)
    assert licence is not None
    licence.licence_type = "direct_non_exclusive"
    licence.owner = body.licensor
    licence.source = (
        f"Online non-exclusive licence {text.CURRENT.version}, accepted "
        f"{at.date().isoformat()} by {body.signer_name} ({body.signer_capacity})"
    )
    licence.proof_url = (
        f"{settings.public_web_url.rstrip('/')}/studio/titles/{title.id}?tab=Rights#agreement"
    )
    licence.starts_at = at
    licence.ends_at = _ends(row)
    licence.territory_mode = "deny" if body.territory_mode == "worldwide" else "allow"
    licence.downloads = body.downloads
    licence.clips = body.clips
    licence.guest_playback = body.guest_playback
    licence.translation = body.translation
    licence.updated_at = at
    await db.execute(delete(LicenceTerritory).where(LicenceTerritory.title_id == title.id))
    if body.territory_mode == "countries":
        db.add_all(LicenceTerritory(title_id=title.id, country=c) for c in row.territories)
    title.updated_at = at
    await record(
        db,
        actor=actor,
        action="licence.accepted",
        target_type="title",
        target_id=title.id,
        details={
            "acceptance_id": str(row.id),
            "agreement_version": row.agreement_version,
            "placeholder": row.placeholder,
            "text_sha256": row.text_sha256,
            "term_years": row.term_years,
            "territory_mode": row.territory_mode,
            "music_basis": row.music_basis,
            "minors": row.minors,
            "revenue_share_bp": row.revenue_share_bp,
            "revenue_effective_from": row.revenue_effective_from.isoformat(),
        },
    )
    await db.commit()
    await invalidate(redis)
    return await title_agreement(db, settings, title)

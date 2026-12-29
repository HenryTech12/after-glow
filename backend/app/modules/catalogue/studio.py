"""Studio catalogue (spec 8.16): titles and their metadata, rights and licences (D-067, D-088),
review and publishing, home collections, and licences about to end.

Who may do what (checked here, on the server):
- creators make titles (their submissions), edit them while draft or in review, send them to
  review or take them back; they see only their own;
- editors (and admins) edit any title, its rights, publish, schedule, unpublish, delete
  unpublished titles and arrange the home collections;
- moderators see titles, read-only.
Every change is audit-logged and invalidates the catalogue cache.
"""

import re
import secrets
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Path, Query, Response
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import distinct_on, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.api import API_PREFIX
from app.core.deps import DbSession, RedisClient
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.auth.deps import SignedIn, require_roles
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import (
    AGE_RATINGS,
    Artwork,
    Collection,
    CollectionItem,
    Country,
    Credit,
    Episode,
    Genre,
    Language,
    Licence,
    LicenceTerritory,
    Person,
    Season,
    Title,
    TitleAgeRating,
    TitleGenre,
    TitleLanguage,
)
from app.modules.catalogue.still_urls import art_urls
from app.modules.catalogue.studio_schemas import (
    AgeRatingIn,
    ArtworkIn,
    CollectionPatch,
    EpisodeReleaseIn,
    EpisodeStill,
    ExpiringLicence,
    ExpiringLicences,
    Markers,
    MoveIn,
    StatusIn,
    StudioCollection,
    StudioCollections,
    StudioCredit,
    StudioEpisodeOut,
    StudioSeason,
    StudioSeasonOut,
    StudioTitle,
    StudioTitles,
    TitleCreate,
    TitlePatch,
    TitleRights,
)
from app.modules.catalogue.text import person_slug, title_slug
from app.modules.onboarding import service as onboarding
from app.modules.onboarding.models import RevenueTerms
from app.modules.uploads.models import MediaAsset, ProcessingJob

router = APIRouter(prefix=f"{API_PREFIX}/studio", tags=["studio"])

Viewers = Annotated[SignedIn, require_roles("editor", "moderator", "creator")]
Makers = Annotated[SignedIn, require_roles("editor", "creator")]
Editors = Annotated[SignedIn, require_roles("editor")]
TitleId = Annotated[str, Path(min_length=1, max_length=120)]

EXPIRING_DAYS = 30
ARTWORK_KEY = re.compile(r"^[a-z0-9-]{1,40}$")


def invalid(message: str) -> AppError:
    return AppError("VALIDATION_ERROR", message, 422)


def not_found() -> AppError:
    return AppError("TITLE_NOT_FOUND", "That title was not found.", 404)


def forbidden() -> AppError:
    return AppError("STUDIO_FORBIDDEN", "Your role can’t edit this title.", 403)


class Actor:
    def __init__(self, account: SignedIn, roles: set[str]) -> None:
        self.id = account.user.id
        self.name = account.user.display_name
        self.roles = roles

    @property
    def staff(self) -> bool:
        return bool(self.roles - {"creator"})

    @property
    def editor(self) -> bool:
        return bool(self.roles & {"admin", "editor"})


async def actor_of(db: AsyncSession, account: SignedIn) -> Actor:
    return Actor(account, set(await sessions.roles_of(db, account.user.id)))


# ---- Reading a title -------------------------------------------------------------------


async def _title(db: AsyncSession, actor: Actor, key: str) -> Title:
    title = (await db.scalars(select(Title).where((Title.id == key) | (Title.slug == key)))).first()
    if title is None or not (actor.staff or title.submitted_by == actor.id):
        raise not_found()
    return title


def blockers(title: Title, licence: Licence, territories: list[str], at: datetime) -> list[str]:
    missing: list[str] = []
    if not licence.licence_type:
        missing.append("Licence type")
    if not licence.source.strip():
        missing.append("Licence source")
    if not licence.proof_url.strip():
        missing.append("Proof of licence")
    if not licence.owner.strip():
        missing.append("Rights owner")
    if licence.ends_at <= at:
        missing.append("A licence that has not ended")
    if licence.territory_mode == "allow" and not territories:
        missing.append("At least one allowed territory")
    if title.video_ready_at is None:
        missing.append("Processed video (upload it and wait for the H.264 ladder)")
    return missing


def episode_markers(e: Episode) -> Markers:
    return Markers(
        intro=(e.intro_start, e.intro_end)
        if e.intro_start is not None and e.intro_end is not None
        else None,
        recap=(e.recap_start, e.recap_end)
        if e.recap_start is not None and e.recap_end is not None
        else None,
        credits_start=e.credits_start,
    )


async def episode_videos(
    db: AsyncSession, episodes: list[Episode]
) -> dict[str, tuple[str, str | None]]:
    """Each episode's cut and its latest processing job: ready once a cut plays, else how
    its latest upload is doing."""
    if not episodes:
        return {}
    rows = (
        await db.execute(
            select(MediaAsset.episode_id, ProcessingJob.id, ProcessingJob.stage)
            .join(ProcessingJob, ProcessingJob.asset_id == MediaAsset.id)
            .where(MediaAsset.episode_id.in_([e.id for e in episodes]))
            .order_by(MediaAsset.episode_id, ProcessingJob.created_at.desc())
            .ext(distinct_on(MediaAsset.episode_id))
        )
    ).all()
    latest = {eid: (job, stage) for eid, job, stage in rows if eid is not None}
    out: dict[str, tuple[str, str | None]] = {}
    for e in episodes:
        job, stage = latest.get(e.id, (None, None))
        if e.media_asset_id is not None:
            out[e.id] = ("ready", job)
        elif stage is None:
            out[e.id] = ("none", None)
        else:
            out[e.id] = ("failed" if stage == "failed" else "processing", job)
    return out


def still_out(e: Episode) -> EpisodeStill:
    src, srcset = art_urls(e.still_key)
    return EpisodeStill(
        status=e.still_status,
        source=e.still_source,
        src=src,
        srcset=srcset,
        error=e.still_error,
    )


async def view(db: AsyncSession, title: Title) -> StudioTitle:
    tid = title.id
    licence = await db.get(Licence, tid)
    assert licence is not None  # every title is created with its licence row
    art = await db.get(Artwork, tid)
    genres = (
        await db.scalars(
            select(TitleGenre.genre).where(TitleGenre.title_id == tid).order_by(TitleGenre.position)
        )
    ).all()
    langs: dict[str, list[str]] = defaultdict(list)
    for kind, code in (
        await db.execute(
            select(TitleLanguage.kind, TitleLanguage.language)
            .where(TitleLanguage.title_id == tid)
            .order_by(TitleLanguage.kind, TitleLanguage.position)
        )
    ).all():
        langs[kind].append(code)
    credits = (
        await db.execute(
            select(Credit.kind, Person.name, Credit.role)
            .join(Person, Person.id == Credit.person_id)
            .where(Credit.title_id == tid)
            .order_by(Credit.kind, Credit.position)
        )
    ).all()
    seasons = (
        await db.scalars(select(Season).where(Season.title_id == tid).order_by(Season.number))
    ).all()
    episodes: dict[uuid.UUID, list[Episode]] = defaultdict(list)
    for ep in (
        await db.scalars(
            select(Episode)
            .where(Episode.season_id.in_([s.id for s in seasons]))
            .order_by(Episode.number)
        )
    ).all():
        episodes[ep.season_id].append(ep)
    videos = await episode_videos(db, [e for eps in episodes.values() for e in eps])
    territories = list(
        (
            await db.scalars(
                select(LicenceTerritory.country)
                .where(LicenceTerritory.title_id == tid)
                .order_by(LicenceTerritory.country)
            )
        ).all()
    )
    ratings = (
        await db.scalars(
            select(TitleAgeRating)
            .where(TitleAgeRating.title_id == tid)
            .order_by(TitleAgeRating.territory)
        )
    ).all()
    return StudioTitle(
        id=tid,
        slug=title.slug,
        title=title.title,
        kind=title.kind,
        status=title.status,
        publish_at=title.publish_at,
        year=title.year,
        runtime_min=title.runtime_min,
        age_rating=title.age_rating,
        tagline=title.tagline,
        synopsis=title.synopsis,
        genres=list(genres),
        country=title.country,
        original_language=title.original_language,
        audio_languages=langs["audio"],
        subtitle_languages=langs["subtitle"],
        markers=Markers(
            intro=(title.intro_start, title.intro_end)
            if title.intro_start is not None and title.intro_end is not None
            else None,
            recap=(title.recap_start, title.recap_end)
            if title.recap_start is not None and title.recap_end is not None
            else None,
            credits_start=title.credits_start,
        ),
        seasons=[
            StudioSeasonOut(
                number=s.number,
                episodes=[
                    StudioEpisodeOut(
                        id=e.id,
                        number=e.number,
                        title=e.title,
                        runtime_min=e.runtime_min,
                        markers=episode_markers(e),
                        status=e.status,
                        publish_at=e.publish_at,
                        video=videos.get(e.id, ("none", None))[0],
                        job_id=videos.get(e.id, ("none", None))[1],
                        duration_sec=e.duration_sec,
                        synopsis=e.synopsis,
                        still=still_out(e),
                    )
                    for e in episodes[s.id]
                ],
            )
            for s in seasons
        ],
        cast=[StudioCredit(name=n, role=r) for k, n, r in credits if k == "cast"],
        crew=[StudioCredit(name=n, role=r) for k, n, r in credits if k == "crew"],
        rights=TitleRights(
            licence_type=licence.licence_type,
            licence_source=licence.source,
            licence_proof_url=licence.proof_url,
            owner=licence.owner,
            starts_at=licence.starts_at,
            ends_at=licence.ends_at,
            territory_mode=licence.territory_mode,
            territories=territories,
            drm_required=licence.drm_required,
            downloads=licence.downloads,
            clips=licence.clips,
            live_commentary=licence.live_commentary,
            guest_playback=licence.guest_playback,
            translation=licence.translation,
            age_ratings=[
                AgeRatingIn(territory=r.territory, label=r.label, min_age=r.min_age)
                for r in ratings
            ],
        ),
        artwork=ArtworkIn(
            key=art.key if art else title.slug[:40],
            kicker=art.kicker if art else None,
            scene=art.scene if art else None,
            subject=art.subject if art else None,
            palette=art.palette if art else None,
        ),
        job_id=await db.scalar(
            select(ProcessingJob.id)
            .where(ProcessingJob.title_id == title.id)
            .order_by(ProcessingJob.created_at.desc())
            .limit(1)
        ),
        created_by=str(title.created_by) if title.created_by else "seed",
        submitted_by=str(title.submitted_by) if title.submitted_by else None,
        review_note=title.review_note,
        updated_at=title.updated_at,
        publish_blockers=blockers(title, licence, territories, datetime.now(UTC)),
        agreement=onboarding.status_of(
            await onboarding.current_acceptance(db, title.id), await db.get(RevenueTerms, title.id)
        ),
    )


async def _changed(
    db: AsyncSession,
    redis: Any,
    actor: Actor,
    action: str,
    title_id: str,
    details: dict[str, Any] | None = None,
) -> None:
    await record(
        db,
        actor=actor.id,
        action=action,
        target_type="title",
        target_id=title_id,
        details=details,
    )
    await db.commit()
    await invalidate(redis)


# ---- Titles --------------------------------------------------------------------------------


@router.get("/titles", response_model=StudioTitles)
async def list_titles(
    account: Viewers,
    db: DbSession,
    q: Annotated[str, Query(max_length=120)] = "",
    status: Annotated[str | None, Query(max_length=12)] = None,
) -> StudioTitles:
    actor = await actor_of(db, account)
    stmt = select(Title).order_by(Title.updated_at.desc(), Title.id).limit(500)
    if not actor.staff:
        stmt = stmt.where(Title.submitted_by == actor.id)
    if q.strip():
        stmt = stmt.where(
            func.f_unaccent(func.lower(Title.title)).contains(
                func.f_unaccent(func.lower(q.strip()))
            )
        )
    if status:
        stmt = stmt.where(Title.status == status)
    return StudioTitles(items=[await view(db, t) for t in (await db.scalars(stmt)).all()])


@router.get("/titles/{title_id}", response_model=StudioTitle)
async def get_title(title_id: TitleId, account: Viewers, db: DbSession) -> StudioTitle:
    return await view(db, await _title(db, await actor_of(db, account), title_id))


@router.post("/titles", response_model=StudioTitle, status_code=201)
async def create_title(
    body: TitleCreate, account: Makers, db: DbSession, redis: RedisClient
) -> StudioTitle:
    actor = await actor_of(db, account)
    name = body.title.strip()
    if not 2 <= len(name) <= 120:
        raise invalid("Give the title a name.")
    slug = title_slug(name) or "untitled"
    while await db.scalar(select(func.count()).where(Title.slug == slug)):
        slug = f"{title_slug(name)[:52] or 'untitled'}-{secrets.randbelow(9000) + 1000}"
    at = datetime.now(UTC)
    creator = not actor.staff
    title = Title(
        id=f"ttl_{secrets.token_hex(6)}",
        slug=slug,
        title=name,
        kind=body.kind,
        status="draft",
        year=at.year,
        runtime_min=90,
        age_rating="13+",
        min_age=AGE_RATINGS["13+"],
        country=await _default(db, Country.code, "NG"),
        original_language=await _default(db, Language.code, "en"),
        created_by=actor.id,
        submitted_by=actor.id if creator else None,
    )
    db.add(title)
    await db.flush()
    start = at.replace(hour=0, minute=0, second=0, microsecond=0)
    db.add(
        Licence(
            title_id=title.id,
            owner=actor.name if creator else "",
            starts_at=start,
            ends_at=start + timedelta(days=730),
            territory_mode="allow",
        )
    )
    db.add(Artwork(title_id=title.id, key=slug[:40], scene="hills"))
    db.add(
        TitleLanguage(title_id=title.id, kind="audio", language=title.original_language, position=0)
    )
    if body.kind == "series":
        db.add(Season(title_id=title.id, number=1, year=at.year))
    await _changed(db, redis, actor, "title.created", title.id, {"title": name})
    return await view(db, title)


async def _default(db: AsyncSession, column: Any, preferred: str) -> str:
    if await db.scalar(select(func.count()).where(column == preferred)):
        return preferred
    first = await db.scalar(select(column).order_by(column).limit(1))
    if first is None:
        raise invalid("Load the reference data (countries and languages) first.")
    return str(first)


def can_edit(actor: Actor, title: Title) -> None:
    if actor.editor:
        return
    if (
        "creator" in actor.roles
        and title.submitted_by == actor.id
        and title.status in ("draft", "in_review")
    ):
        return
    raise forbidden()


async def _known(db: AsyncSession, column: Any, codes: list[str], what: str) -> None:
    if not codes:
        return
    found = set((await db.scalars(select(column).where(column.in_(codes)))).all())
    unknown = [c for c in codes if c not in found]
    if unknown:
        raise invalid(f"Unknown {what}: {', '.join(unknown)}.")


def _check_markers(markers: Markers, runtime_min: int) -> None:
    secs = runtime_min * 60
    for name, span in (("intro", markers.intro), ("recap", markers.recap)):
        if span and (span[0] < 0 or span[1] <= span[0] or span[1] > secs):
            raise invalid(f"The {name} marker must end after it starts, inside the running time.")
    if markers.credits_start is not None and not 0 <= markers.credits_start <= secs:
        raise invalid("Credits must start inside the running time.")


@router.patch("/titles/{title_id}", response_model=StudioTitle)
async def edit_title(
    title_id: TitleId, body: TitlePatch, account: Makers, db: DbSession, redis: RedisClient
) -> StudioTitle:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    can_edit(actor, title)
    sent = body.model_fields_set
    if body.title is not None:
        name = body.title.strip()
        if not 1 <= len(name) <= 160:
            raise invalid("The title needs a name.")
        title.title = name
    if body.year is not None:
        if not 1900 <= body.year <= 2100:
            raise invalid("Enter a year between 1900 and 2100.")
        title.year = body.year
    if body.runtime_min is not None:
        if not 1 <= body.runtime_min <= 600:
            raise invalid("Running time is 1 to 600 minutes.")
        title.runtime_min = body.runtime_min
    if body.age_rating is not None:
        title.age_rating = body.age_rating
        title.min_age = AGE_RATINGS[body.age_rating]
    if body.tagline is not None:
        title.tagline = body.tagline.strip()
    if body.synopsis is not None:
        if len(body.synopsis) > 1000:
            raise invalid("Keep the synopsis under 1,000 characters.")
        title.synopsis = body.synopsis.strip()
    if body.country is not None:
        await _known(db, Country.code, [body.country], "country")
        title.country = body.country
    if body.original_language is not None:
        await _known(db, Language.code, [body.original_language], "language")
        title.original_language = body.original_language
    markers = body.markers if "markers" in sent and body.markers is not None else None
    current = Markers(
        intro=(title.intro_start, title.intro_end) if title.intro_start is not None else None,
        recap=(title.recap_start, title.recap_end) if title.recap_start is not None else None,
        credits_start=title.credits_start,
    )
    _check_markers(markers or current, title.runtime_min)
    if markers is not None:
        title.intro_start, title.intro_end = markers.intro or (None, None)
        title.recap_start, title.recap_end = markers.recap or (None, None)
        title.credits_start = markers.credits_start
    if body.genres is not None:
        genres = list(dict.fromkeys(body.genres))
        await _known(db, Genre.slug, genres, "genre")
        await db.execute(delete(TitleGenre).where(TitleGenre.title_id == title.id))
        db.add_all(TitleGenre(title_id=title.id, genre=g, position=i) for i, g in enumerate(genres))
    for kind, codes in (("audio", body.audio_languages), ("subtitle", body.subtitle_languages)):
        if codes is None:
            continue
        codes = list(dict.fromkeys(codes))
        await _known(db, Language.code, codes, "language")
        await db.execute(
            delete(TitleLanguage).where(
                TitleLanguage.title_id == title.id, TitleLanguage.kind == kind
            )
        )
        db.add_all(
            TitleLanguage(title_id=title.id, kind=kind, language=c, position=i)
            for i, c in enumerate(codes)
        )
    if body.cast is not None or body.crew is not None:
        await _credits(db, title.id, body.cast, body.crew)
    if body.seasons is not None:
        await _seasons(db, title, body.seasons)
    if body.artwork is not None:
        if not ARTWORK_KEY.match(body.artwork.key):
            raise invalid("Artwork key is letters, digits and dashes.")
        await db.execute(
            insert(Artwork)
            .values(title_id=title.id, **body.artwork.model_dump())
            .on_conflict_do_update(index_elements=["title_id"], set_=body.artwork.model_dump())
        )
    title.updated_at = datetime.now(UTC)
    await _changed(db, redis, actor, "title.edited", title.id, {"fields": sorted(sent)})
    return await view(db, title)


async def _credits(
    db: AsyncSession,
    title_id: str,
    cast: list[StudioCredit] | None,
    crew: list[StudioCredit] | None,
) -> None:
    for kind, people in (("cast", cast), ("crew", crew)):
        if people is None:
            continue
        for p in people:
            if not p.name.strip() or not p.role.strip() or not person_slug(p.name):
                raise invalid("Every credit needs a name and a role.")
        names = {p.name.strip() for p in people}
        if names:
            await db.execute(
                insert(Person)
                .values([{"slug": person_slug(n), "name": n} for n in sorted(names)])
                .on_conflict_do_nothing(index_elements=["slug"])
            )
        ids = dict(
            (
                await db.execute(
                    select(Person.slug, Person.id).where(
                        Person.slug.in_([person_slug(n) for n in names])
                    )
                )
            ).all()
        )
        await db.execute(delete(Credit).where(Credit.title_id == title_id, Credit.kind == kind))
        db.add_all(
            Credit(
                title_id=title_id,
                person_id=ids[person_slug(p.name.strip())],
                kind=kind,
                role=p.role.strip(),
                position=i,
            )
            for i, p in enumerate(people)
        )


async def _seasons(db: AsyncSession, title: Title, seasons: list[StudioSeason]) -> None:
    """Updates seasons and episodes in place (D-079): an episode keeps its id, release, cut,
    circle and viewers' progress through renumbering and moves between seasons. A new episode
    starts as a draft. An episode with an uploaded video is not removed."""
    if title.kind != "series" and seasons:
        raise invalid("Only series have seasons.")
    numbers = [s.number for s in seasons]
    if len(set(numbers)) != len(numbers):
        raise invalid("Each season needs its own number.")
    for s in seasons:
        eps = [e.number for e in s.episodes]
        if len(set(eps)) != len(eps):
            raise invalid("Each episode in a season needs its own number.")
        for e in s.episodes:
            if not e.title.strip() or e.runtime_min <= 0:
                raise invalid("Every episode needs a title and a running time.")
            if e.markers is not None:
                _check_markers(e.markers, e.runtime_min)
    rows = {
        r.number: r
        for r in (await db.scalars(select(Season).where(Season.title_id == title.id))).all()
    }
    existing = {
        e.id: e
        for e in (
            await db.scalars(
                select(Episode).where(Episode.season_id.in_([r.id for r in rows.values()]))
            )
        ).all()
    }
    sent = [e.id for s in seasons for e in s.episodes if e.id is not None]
    if len(set(sent)) != len(sent):
        raise invalid("An episode can only be listed once.")
    kept = {i for i in sent if i in existing}
    removed = [e for i, e in existing.items() if i not in kept]
    if removed:
        with_video = set(
            (
                await db.scalars(
                    select(MediaAsset.episode_id).where(
                        MediaAsset.episode_id.in_([e.id for e in removed])
                    )
                )
            ).all()
        )
        blocked = [e for e in removed if e.id in with_video]
        if blocked:
            raise AppError(
                "STATUS_CONFLICT",
                f"“{blocked[0].title}” has a video, so it can’t be removed. "
                "Set it back to draft to hide it.",
                409,
            )
    for s in seasons:
        if s.number not in rows:
            row = Season(title_id=title.id, number=s.number, year=title.year + s.number - 1)
            db.add(row)
            rows[s.number] = row
        rows[s.number].year = title.year + s.number - 1
    await db.flush()
    # Kept episodes first take numbers no one uses, so renumbering never collides.
    for i, eid in enumerate(sorted(kept)):
        existing[eid].number = -(i + 1)
    for gone in removed:
        await db.delete(gone)
    await db.flush()
    for s in seasons:
        season = rows[s.number]
        for e in s.episodes:
            if e.id in kept:
                ep = existing[e.id]
                ep.season_id = season.id
                ep.number = e.number
                ep.title = e.title.strip()
                ep.runtime_min = e.runtime_min
                if e.synopsis is not None:
                    ep.synopsis = e.synopsis.strip()
            else:
                ep = Episode(
                    id=f"ep_{secrets.token_hex(8)}",
                    season_id=season.id,
                    number=e.number,
                    title=e.title.strip(),
                    runtime_min=e.runtime_min,
                    synopsis=(e.synopsis or "").strip(),
                    status="draft",
                )
                db.add(ep)
            if e.markers is not None:
                ep.intro_start, ep.intro_end = e.markers.intro or (None, None)
                ep.recap_start, ep.recap_end = e.markers.recap or (None, None)
                ep.credits_start = e.markers.credits_start
    await db.flush()
    listed = set(numbers)
    for number, row in rows.items():
        if number not in listed:
            await db.delete(row)
    await db.flush()


@router.delete("/titles/{title_id}", status_code=204)
async def delete_title(
    title_id: TitleId, account: Makers, db: DbSession, redis: RedisClient
) -> Response:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    if title.status == "published":
        raise AppError("STATUS_CONFLICT", "Unpublish a title before deleting it.", 409)
    if not actor.editor and not (
        title.submitted_by == actor.id and title.status in ("draft", "in_review")
    ):
        raise forbidden()
    name = title.title
    await db.delete(title)
    await _changed(db, redis, actor, "title.deleted", title_id, {"title": name})
    return Response(status_code=204)


# ---- Rights --------------------------------------------------------------------------------


@router.put("/titles/{title_id}/rights", response_model=StudioTitle)
async def put_rights(
    title_id: TitleId, body: TitleRights, account: Editors, db: DbSession, redis: RedisClient
) -> StudioTitle:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    if not body.ends_at > body.starts_at:
        raise invalid("The licence must end after it starts.")
    if body.starts_at.tzinfo is None or body.ends_at.tzinfo is None:
        raise invalid("Give licence times with a time zone (UTC).")
    territories = sorted(set(body.territories))
    ratings = {r.territory: r for r in body.age_ratings}
    if len(ratings) != len(body.age_ratings):
        raise invalid("Give each territory one age rating.")
    licence = await db.get(Licence, title.id)
    assert licence is not None
    before = (licence.starts_at, licence.ends_at, licence.territory_mode)
    licence.licence_type = body.licence_type
    licence.source = body.licence_source.strip()
    licence.proof_url = body.licence_proof_url
    licence.owner = body.owner.strip()
    licence.starts_at = body.starts_at
    licence.ends_at = body.ends_at
    licence.territory_mode = body.territory_mode
    licence.tier = "free"
    licence.drm_required = body.drm_required
    licence.downloads = body.downloads
    licence.clips = body.clips
    licence.live_commentary = body.live_commentary
    licence.guest_playback = body.guest_playback
    licence.translation = body.translation
    licence.updated_at = datetime.now(UTC)
    await db.execute(delete(LicenceTerritory).where(LicenceTerritory.title_id == title.id))
    db.add_all(LicenceTerritory(title_id=title.id, country=c) for c in territories)
    await db.execute(delete(TitleAgeRating).where(TitleAgeRating.title_id == title.id))
    db.add_all(
        TitleAgeRating(title_id=title.id, territory=t, label=r.label.strip(), min_age=r.min_age)
        for t, r in ratings.items()
    )
    title.updated_at = datetime.now(UTC)
    await _changed(
        db,
        redis,
        actor,
        "title.rights_edited",
        title.id,
        {
            "licence_type": body.licence_type,
            "window_changed": before[:2] != (body.starts_at, body.ends_at),
            "territory_mode": body.territory_mode,
            "territories": len(territories),
            "drm_required": body.drm_required,
        },
    )
    return await view(db, title)


# ---- Status --------------------------------------------------------------------------------


def _need_editor(actor: Actor) -> None:
    if not actor.editor:
        raise AppError("STUDIO_FORBIDDEN", "Your role can’t do that.", 403)


@router.post("/titles/{title_id}/status", response_model=StudioTitle)
async def set_status(
    title_id: TitleId, body: StatusIn, account: Makers, db: DbSession, redis: RedisClient
) -> StudioTitle:
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    at = datetime.now(UTC)
    if body.status == "in_review":
        can_edit(actor, title)
        if title.status != "draft":
            raise AppError("STATUS_CONFLICT", "Only drafts go to review.", 409)
        blocked = await onboarding.review_blocker(db, title)
        if blocked:
            raise AppError("AGREEMENT_REQUIRED", blocked, 422)
        title.status = "in_review"
        title.review_note = None
    elif body.status == "draft":
        if title.submitted_by == actor.id and title.status == "in_review":
            title.status = "draft"
        else:
            _need_editor(actor)
            title.status = "draft"
            title.review_note = body.note.strip() if body.note else None
        title.publish_at = None
    else:
        _need_editor(actor)
        if title.status == "published":
            raise AppError("STATUS_CONFLICT", "This title is already published.", 409)
        licence = await db.get(Licence, title.id)
        assert licence is not None
        territories = list(
            (
                await db.scalars(
                    select(LicenceTerritory.country).where(LicenceTerritory.title_id == title.id)
                )
            ).all()
        )
        missing = blockers(title, licence, territories, at)
        video_missing = title.video_ready_at is None
        rights_missing = [m for m in missing if not m.startswith("Processed video")]
        if rights_missing:
            raise AppError(
                "RIGHTS_INVALID",
                f"Before publishing, add: {', '.join(rights_missing)}.",
                422,
                details={"missing": rights_missing},
            )
        if video_missing:
            raise AppError(
                "VIDEO_NOT_READY", "Upload the video and wait for the H.264 ladder first.", 422
            )
        if body.status == "scheduled":
            if body.publish_at is None or body.publish_at.tzinfo is None or body.publish_at <= at:
                raise invalid("Schedule a time in the future.")
            title.publish_at = body.publish_at
        else:
            title.publish_at = None
        title.status = body.status
    title.updated_at = at
    await _changed(db, redis, actor, "title.status", title.id, {"status": title.status})
    return await view(db, title)


EpisodeId = Annotated[str, Path(min_length=1, max_length=96)]


@router.put("/titles/{title_id}/episodes/{episode_id}/release", response_model=StudioTitle)
async def release_episode(
    title_id: TitleId,
    episode_id: EpisodeId,
    body: EpisodeReleaseIn,
    account: Makers,
    db: DbSession,
    redis: RedisClient,
) -> StudioTitle:
    """Draft, scheduled or published, per episode (D-079). On a title viewers can see, only
    editors change what is out; on a title not yet out, whoever edits it plans its releases.
    An episode is released only once its own cut is ready."""
    actor = await actor_of(db, account)
    title = await _title(db, actor, title_id)
    if title.status in ("published", "scheduled"):
        _need_editor(actor)
    else:
        can_edit(actor, title)
    episode = (
        await db.scalars(
            select(Episode)
            .join(Season, Season.id == Episode.season_id)
            .where(Episode.id == episode_id, Season.title_id == title.id)
            .with_for_update(of=Episode)
        )
    ).first()
    if episode is None:
        raise AppError("EPISODE_NOT_FOUND", "We could not find that episode.", 404)
    at = datetime.now(UTC)
    if body.status != "draft" and episode.video_ready_at is None:
        raise AppError(
            "VIDEO_NOT_READY",
            "Upload this episode’s video and wait for the H.264 ladder first.",
            422,
        )
    if body.status == "scheduled":
        if body.publish_at is None or body.publish_at.tzinfo is None or body.publish_at <= at:
            raise invalid("Schedule a time in the future.")
        episode.publish_at = body.publish_at
    else:
        episode.publish_at = None
    episode.status = body.status
    title.updated_at = at
    await _changed(
        db,
        redis,
        actor,
        "episode.release",
        title.id,
        {
            "episode": episode.id,
            "status": episode.status,
            "publish_at": episode.publish_at.isoformat() if episode.publish_at else None,
        },
    )
    return await view(db, title)


# ---- Licences ending soon ------------------------------------------------------------------


@router.get("/licences/expiring", response_model=ExpiringLicences)
async def expiring(
    account: Viewers,
    db: DbSession,
    days: Annotated[int, Query(ge=1, le=365)] = EXPIRING_DAYS,
) -> ExpiringLicences:
    """Titles whose licence ends within `days` (30 by default), soonest first."""
    actor = await actor_of(db, account)
    at = datetime.now(UTC)
    stmt = (
        select(Title.id, Title.title, Title.status, Licence.ends_at)
        .join(Licence, Licence.title_id == Title.id)
        .where(Licence.ends_at > at, Licence.ends_at <= at + timedelta(days=days))
        .order_by(Licence.ends_at, Title.id)
    )
    if not actor.staff:
        stmt = stmt.where(Title.submitted_by == actor.id)
    return ExpiringLicences(
        items=[
            ExpiringLicence(
                title_id=tid,
                title=name,
                status=status,
                ends_at=ends,
                days_left=max(0, (ends - at).days),
            )
            for tid, name, status, ends in (await db.execute(stmt)).all()
        ]
    )


# ---- Collections ---------------------------------------------------------------------------


async def _collections(db: AsyncSession) -> StudioCollections:
    rows = (await db.scalars(select(Collection).order_by(Collection.position))).all()
    items: dict[str, list[str]] = defaultdict(list)
    for cid, tid in (
        await db.execute(
            select(CollectionItem.collection_id, CollectionItem.title_id).order_by(
                CollectionItem.collection_id, CollectionItem.position
            )
        )
    ).all():
        items[cid].append(tid)
    return StudioCollections(
        items=[
            StudioCollection(
                id=c.id,
                kind=c.kind,
                title=c.title,
                title_ids=items[c.id],
                starts_at=c.starts_at,
                ends_at=c.ends_at,
            )
            for c in rows
        ]
    )


@router.get("/collections", response_model=StudioCollections)
async def list_collections(account: Editors, db: DbSession) -> StudioCollections:
    return await _collections(db)


@router.patch("/collections/{collection_id}", response_model=StudioCollection)
async def edit_collection(
    collection_id: Annotated[str, Path(max_length=64)],
    body: CollectionPatch,
    account: Editors,
    db: DbSession,
    redis: RedisClient,
) -> StudioCollection:
    actor = await actor_of(db, account)
    collection = await db.get(Collection, collection_id)
    if collection is None:
        raise AppError("COLLECTION_NOT_FOUND", "That collection was not found.", 404)
    sent = body.model_fields_set
    if body.title_ids is not None:
        ids = list(dict.fromkeys(body.title_ids))
        published = set(
            (
                await db.scalars(
                    select(Title.id).where(Title.id.in_(ids), Title.status == "published")
                )
            ).all()
        )
        if len(published) != len(ids):
            raise invalid("Collections can hold only published titles.")
        if collection.kind == "hero" and not 1 <= len(ids) <= 5:
            raise invalid("The hero shows 1 to 5 titles.")
        badges = dict(
            (
                await db.execute(
                    select(CollectionItem.title_id, CollectionItem.badge).where(
                        CollectionItem.collection_id == collection.id
                    )
                )
            ).all()
        )
        await db.execute(
            delete(CollectionItem).where(CollectionItem.collection_id == collection.id)
        )
        db.add_all(
            CollectionItem(
                collection_id=collection.id,
                title_id=tid,
                position=i,
                badge=badges.get(tid) or ("Featured" if collection.kind == "hero" else None),
            )
            for i, tid in enumerate(ids)
        )
    starts = body.starts_at if "starts_at" in sent else collection.starts_at
    ends = body.ends_at if "ends_at" in sent else collection.ends_at
    if starts and ends and not ends > starts:
        raise invalid("The schedule must end after it starts.")
    collection.starts_at = starts
    collection.ends_at = ends
    if body.title is not None and body.title.strip():
        collection.title = body.title.strip()[:80]
    collection.updated_at = datetime.now(UTC)
    await record(
        db,
        actor=actor.id,
        action="collection.edited",
        target_type="collection",
        target_id=collection.id,
    )
    await db.commit()
    await invalidate(redis)
    return next(c for c in (await _collections(db)).items if c.id == collection.id)


@router.post("/collections/{collection_id}/move", response_model=StudioCollections)
async def move_collection(
    collection_id: Annotated[str, Path(max_length=64)],
    body: MoveIn,
    account: Editors,
    db: DbSession,
    redis: RedisClient,
) -> StudioCollections:
    """Moves a row up or down; the hero stays first."""
    actor = await actor_of(db, account)
    rows = list((await db.scalars(select(Collection).order_by(Collection.position))).all())
    i = next((n for n, c in enumerate(rows) if c.id == collection_id), -1)
    if i < 0:
        raise AppError("COLLECTION_NOT_FOUND", "That collection was not found.", 404)
    j = i - 1 if body.dir == "up" else i + 1
    if rows[i].kind == "hero" or not 0 <= j < len(rows) or rows[j].kind == "hero":
        return await _collections(db)
    rows[i], rows[j] = rows[j], rows[i]
    for position, c in enumerate(rows):
        await db.execute(update(Collection).where(Collection.id == c.id).values(position=position))
    await record(
        db,
        actor=actor.id,
        action="collection.moved",
        target_type="collection",
        target_id=collection_id,
        details={"dir": body.dir},
    )
    await db.commit()
    await invalidate(redis)
    return await _collections(db)

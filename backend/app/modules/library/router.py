"""The current profile's watchlist and progress, and the guest -> account merge (spec 8.2)."""

from typing import Annotated, Any

from fastapi import APIRouter, Header
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert

from app.core.api import API_PREFIX
from app.core.deps import DbSession
from app.core.errors import AppError
from app.modules.auth.deps import CurrentProfile
from app.modules.library import service
from app.modules.library.models import GuestMerge, WatchProgress
from app.modules.library.schemas import Library, ProgressRecordIO, WatchlistPut

router = APIRouter(prefix=f"{API_PREFIX}/me", tags=["library"])


class GuestLibraryIn(BaseModel):
    watchlist: Annotated[list[Any], Field(max_length=1000)] = Field(default_factory=list)
    progress: Annotated[list[Any], Field(max_length=200)] = Field(default_factory=list)


@router.get("/library", response_model=Library)
async def get_library(watching: CurrentProfile, db: DbSession) -> Library:
    return await service.load(db, watching.profile.id)


@router.put("/watchlist", response_model=Library)
async def put_watchlist(body: WatchlistPut, watching: CurrentProfile, db: DbSession) -> Library:
    items = service.lenient_guest(body.items, []).watchlist
    await service.replace_watchlist(db, watching.profile.id, items)
    await db.commit()
    return await service.load(db, watching.profile.id)


@router.put("/progress", response_model=Library)
async def put_progress(body: ProgressRecordIO, watching: CurrentProfile, db: DbSession) -> Library:
    await service.put_progress(db, watching.profile.id, body)
    await db.commit()
    return await service.load(db, watching.profile.id)


@router.delete("/progress/{title_id}", response_model=Library)
async def delete_progress(title_id: str, watching: CurrentProfile, db: DbSession) -> Library:
    row = await db.get(WatchProgress, (watching.profile.id, title_id))
    if row is not None:
        await db.delete(row)
        await db.commit()
    return await service.load(db, watching.profile.id)


@router.post("/merge-guest", response_model=Library)
async def merge_guest(
    body: GuestLibraryIn,
    watching: CurrentProfile,
    db: DbSession,
    idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
) -> Library:
    """Joins the device's guest watchlist and progress into this profile, once per key."""
    if not idempotency_key:
        raise AppError("IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.", 400)
    profile_id = watching.profile.id
    claimed = await db.execute(
        insert(GuestMerge)
        .values(profile_id=profile_id, idempotency_key=idempotency_key)
        .on_conflict_do_nothing()
        .returning(GuestMerge.idempotency_key)
    )
    if claimed.first() is None:
        # Already merged under this key (a retry): the result is the current library.
        await db.rollback()
        return await service.load(db, profile_id)
    current = await service.load(db, profile_id)
    merged = service.merge(current, service.lenient_guest(body.watchlist, body.progress))
    await service.store(db, profile_id, merged)
    await db.commit()
    return await service.load(db, profile_id)

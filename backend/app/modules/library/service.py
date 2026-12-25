"""Reading and writing a profile's library, and the lossless guest merge (spec 8.2).

Entries are kept only for titles in the catalogue (a foreign key since Increment 5): a device
holding an id the catalogue no longer has (a title removed, a stale cache) drops it quietly
rather than failing the whole write.
"""

import uuid
from typing import Any

from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.catalogue.models import Title
from app.modules.library.models import WatchlistItem, WatchProgress
from app.modules.library.schemas import (
    MAX_PROGRESS,
    MAX_WATCHLIST,
    Library,
    ProgressRecordIO,
    WatchlistItemIO,
)


def _progress_out(row: WatchProgress) -> ProgressRecordIO:
    return ProgressRecordIO.model_validate(
        {
            "title_id": row.title_id,
            "slug": row.slug,
            "kind": row.kind,
            "episode": row.episode,
            "next_episode": row.next_episode,
            "position_sec": row.position_sec,
            "duration_sec": row.duration_sec,
            "finished": row.finished,
            "updated_at": row.updated_at,
            "episodes": row.episodes,
        }
    )


def _progress_row(profile_id: uuid.UUID, rec: ProgressRecordIO) -> WatchProgress:
    return WatchProgress(
        profile_id=profile_id,
        title_id=rec.title_id,
        slug=rec.slug,
        kind=rec.kind,
        episode=rec.episode.model_dump() if rec.episode else None,
        next_episode=rec.next_episode.model_dump() if rec.next_episode else None,
        position_sec=rec.position_sec,
        duration_sec=rec.duration_sec,
        finished=rec.finished,
        episodes={k: v.model_dump() for k, v in rec.episodes.items()},
        updated_at=rec.updated_at,
    )


async def load(db: AsyncSession, profile_id: uuid.UUID) -> Library:
    watch = await db.scalars(
        select(WatchlistItem)
        .where(WatchlistItem.profile_id == profile_id)
        .order_by(WatchlistItem.added_at.desc())
    )
    progress = await db.scalars(
        select(WatchProgress)
        .where(WatchProgress.profile_id == profile_id)
        .order_by(WatchProgress.updated_at.desc())
    )
    return Library(
        watchlist=[WatchlistItemIO(id=w.title_id, added_at=w.added_at) for w in watch],
        progress=[_progress_out(p) for p in progress],
    )


async def known_titles(db: AsyncSession, ids: set[str]) -> set[str]:
    if not ids:
        return set()
    return set((await db.scalars(select(Title.id).where(Title.id.in_(ids)))).all())


async def replace_watchlist(
    db: AsyncSession, profile_id: uuid.UUID, items: list[WatchlistItemIO]
) -> None:
    # The client sends its whole list; duplicates keep their earliest add.
    known = await known_titles(db, {i.id for i in items})
    unique: dict[str, WatchlistItemIO] = {}
    for item in items:
        if item.id not in known:
            continue
        seen = unique.get(item.id)
        if seen is None or item.added_at < seen.added_at:
            unique[item.id] = item
    await db.execute(delete(WatchlistItem).where(WatchlistItem.profile_id == profile_id))
    newest = sorted(unique.values(), key=lambda i: i.added_at, reverse=True)[:MAX_WATCHLIST]
    db.add_all(
        WatchlistItem(profile_id=profile_id, title_id=i.id, added_at=i.added_at) for i in newest
    )


async def _trim_progress(db: AsyncSession, profile_id: uuid.UUID) -> None:
    keep = (
        select(WatchProgress.title_id)
        .where(WatchProgress.profile_id == profile_id)
        .order_by(WatchProgress.updated_at.desc())
        .limit(MAX_PROGRESS)
    )
    await db.execute(
        delete(WatchProgress).where(
            WatchProgress.profile_id == profile_id, WatchProgress.title_id.not_in(keep)
        )
    )


async def put_progress(db: AsyncSession, profile_id: uuid.UUID, rec: ProgressRecordIO) -> None:
    if not await known_titles(db, {rec.title_id}):
        raise AppError("TITLE_NOT_FOUND", "We could not find that title.", 404)
    existing = await db.get(WatchProgress, (profile_id, rec.title_id))
    if existing is not None:
        await db.delete(existing)
        await db.flush()
    db.add(_progress_row(profile_id, rec))
    await db.flush()
    await _trim_progress(db, profile_id)


def merge(account: Library, guest: Library) -> Library:
    """Lossless union: every title kept; per title the newer progress wins, episodes combined."""
    watch: dict[str, WatchlistItemIO] = {}
    for item in [*account.watchlist, *guest.watchlist]:
        seen = watch.get(item.id)
        if seen is None or item.added_at < seen.added_at:
            watch[item.id] = item
    progress: dict[str, ProgressRecordIO] = {}
    for rec in [*account.progress, *guest.progress]:
        seen_rec = progress.get(rec.title_id)
        if seen_rec is None:
            progress[rec.title_id] = rec
            continue
        older, newer = (seen_rec, rec) if seen_rec.updated_at <= rec.updated_at else (rec, seen_rec)
        progress[rec.title_id] = newer.model_copy(
            update={"episodes": {**older.episodes, **newer.episodes}}
        )
    return Library(
        watchlist=sorted(watch.values(), key=lambda i: i.added_at, reverse=True)[:MAX_WATCHLIST],
        progress=sorted(progress.values(), key=lambda p: p.updated_at, reverse=True)[:MAX_PROGRESS],
    )


def lenient_guest(watchlist: list[Any], progress: list[Any]) -> Library:
    """A guest's device store, keeping every valid entry and skipping malformed ones: a stale
    or corrupt item on the device must not block the rest of the merge."""
    items: list[WatchlistItemIO] = []
    for raw in watchlist[: MAX_WATCHLIST * 2]:
        try:
            items.append(WatchlistItemIO.model_validate(raw))
        except ValidationError:
            continue
    records: list[ProgressRecordIO] = []
    for raw in progress[: MAX_PROGRESS * 2]:
        try:
            records.append(ProgressRecordIO.model_validate(raw))
        except ValidationError:
            continue
    return Library(watchlist=items, progress=records)


async def store(db: AsyncSession, profile_id: uuid.UUID, library: Library) -> None:
    await replace_watchlist(db, profile_id, library.watchlist)
    await db.execute(delete(WatchProgress).where(WatchProgress.profile_id == profile_id))
    known = await known_titles(db, {rec.title_id for rec in library.progress})
    db.add_all(_progress_row(profile_id, rec) for rec in library.progress if rec.title_id in known)

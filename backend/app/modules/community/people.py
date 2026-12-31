"""Follows and group membership, as other modules ask about them (parties: who to invite, and
whose invites arrive straight away, D-137 and D-138). Kept apart from the community service so
parties can import it."""

import uuid

from sqlalchemy import case, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.models import Title
from app.modules.community.models import CommunityGroup, Follow, GroupMember, TitleRating


async def follows(db: AsyncSession, follower: uuid.UUID, followed: uuid.UUID) -> bool:
    found = await db.scalar(
        select(Follow.follower_id).where(
            Follow.follower_id == follower, Follow.followed_id == followed
        )
    )
    return found is not None


async def followed_by(db: AsyncSession, user_id: uuid.UUID) -> list[Follow]:
    """Who this account follows, most recent first."""
    return list(
        await db.scalars(
            select(Follow).where(Follow.follower_id == user_id).order_by(Follow.created_at.desc())
        )
    )


async def group_mates(
    db: AsyncSession, group_id: str, user_id: uuid.UUID
) -> list[tuple[uuid.UUID, str]] | None:
    """The other members of a group (account, the name they joined as), or None when this
    account is not a member: then the group is not theirs to invite."""
    rows = (
        await db.execute(
            select(GroupMember.user_id, GroupMember.name)
            .where(GroupMember.group_id == group_id)
            .order_by(GroupMember.joined_at)
        )
    ).all()
    if not any(uid == user_id for uid, _name in rows):
        return None
    return [(uid, name) for uid, name in rows if uid != user_id]


async def hand_over_groups(db: AsyncSession, leaving: list[uuid.UUID]) -> None:
    """Before accounts are erased: each group they own passes to its longest-standing admin, or
    else its longest-standing member who is staying; a group with nobody left is deleted.
    The caller commits, with the erasure."""
    owned = (
        await db.execute(
            select(GroupMember.group_id).where(
                GroupMember.user_id.in_(leaving), GroupMember.role == "owner"
            )
        )
    ).scalars()
    for group_id in list(owned):
        heir = await db.scalar(
            select(GroupMember)
            .where(GroupMember.group_id == group_id, GroupMember.user_id.not_in(leaving))
            .order_by((GroupMember.role == "admin").desc(), GroupMember.joined_at)
            .limit(1)
        )
        if heir is None:
            await db.execute(delete(CommunityGroup).where(CommunityGroup.id == group_id))
        else:
            heir.role = "owner"


async def withdraw_ratings(
    db: AsyncSession,
    *,
    users: list[uuid.UUID] | None = None,
    profile: uuid.UUID | None = None,
) -> int:
    """Deletes the ratings of erased accounts (or of one deleted profile) and takes them out of
    each title's average and count, so a gone person's stars stop counting. Returns how many
    ratings went. Does not commit.

    Averages are recomputed from what is removed, not from the rating rows: a title's count
    also holds ratings from before this platform kept rows (the seeded figures)."""
    where = (
        TitleRating.user_id.in_(users) if users is not None else TitleRating.profile_id == profile
    )
    gone = (
        await db.execute(
            select(
                TitleRating.title_id,
                func.count().label("n"),
                func.sum(TitleRating.rating).label("total"),
            )
            .where(where)
            .group_by(TitleRating.title_id)
        )
    ).all()
    for title_id, n, total in gone:
        remaining = Title.rating_count - n
        await db.execute(
            update(Title)
            .where(Title.id == title_id)
            .values(
                rating_avg=case(
                    (remaining > 0, (Title.rating_avg * Title.rating_count - total) / remaining),
                    else_=0,
                ),
                rating_count=func.greatest(remaining, 0),
            )
        )
    await db.execute(delete(TitleRating).where(where))
    return sum(int(n) for _, n, _ in gone)

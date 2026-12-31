"""Profiles under an account (spec 8.1 "Who's watching?"): up to 5, one Kids option each."""

import uuid
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, BeforeValidator, Field
from sqlalchemy import func, select

from app.core.api import API_PREFIX
from app.core.deps import DbSession
from app.core.errors import AppError
from app.core.validation import display_name
from app.modules.auth import sessions
from app.modules.auth.deps import Account
from app.modules.auth.schemas import AvatarIn, DataModeIn, Preferences, ProfileOut, SessionInfo
from app.modules.community.people import withdraw_ratings
from app.modules.profiles.models import Profile

router = APIRouter(prefix=f"{API_PREFIX}/profiles", tags=["profiles"])

MAX_PROFILES = 5
KIDS_MAX_AGE = 10
ProfileName = Annotated[str, BeforeValidator(lambda v: display_name(v, 20))]


class ProfileCreate(BaseModel):
    name: ProfileName
    avatar: AvatarIn = "ember"
    kids: bool = False
    data_mode: DataModeIn = "auto"
    preferences: Preferences = Field(default_factory=Preferences)
    onboarded: bool = False
    # Movie Circles: left out, the default for the kind of profile (off for kids).
    circles: bool | None = None


class ProfileUpdate(BaseModel):
    name: ProfileName | None = None
    avatar: AvatarIn | None = None
    kids: bool | None = None
    data_mode: DataModeIn | None = None
    preferences: Preferences | None = None
    onboarded: bool | None = None
    # Movie Circles on or off for this profile (kids profiles start with them off).
    circles: bool | None = None


class ProfileList(BaseModel):
    items: list[ProfileOut]


async def owned(db: DbSession, account: Account, profile_id: str) -> Profile:
    try:
        key = uuid.UUID(profile_id)
    except ValueError:
        key = None
    profile = await db.get(Profile, key) if key else None
    if profile is None or profile.user_id != account.user.id:
        raise AppError("PROFILE_NOT_FOUND", "We could not find that profile.", 404)
    return profile


@router.get("", response_model=ProfileList)
async def list_profiles(account: Account, db: DbSession) -> ProfileList:
    rows = await db.scalars(
        select(Profile).where(Profile.user_id == account.user.id).order_by(Profile.created_at)
    )
    return ProfileList(items=[sessions.profile_out(p) for p in rows])


@router.post("", response_model=ProfileOut, status_code=201)
async def create_profile(body: ProfileCreate, account: Account, db: DbSession) -> ProfileOut:
    count = await db.scalar(
        select(func.count()).select_from(Profile).where(Profile.user_id == account.user.id)
    )
    if (count or 0) >= MAX_PROFILES:
        raise AppError("PROFILE_LIMIT", f"An account can have up to {MAX_PROFILES} profiles.", 409)
    profile = Profile(
        user_id=account.user.id,
        name=body.name,
        avatar=body.avatar,
        kids=body.kids,
        max_age=KIDS_MAX_AGE if body.kids else None,
        data_mode=body.data_mode,
        preferences=body.preferences.model_dump(),
        onboarded=body.onboarded,
        circles_enabled=body.circles,
    )
    db.add(profile)
    await db.commit()
    return sessions.profile_out(profile)


@router.patch("/{profile_id}", response_model=ProfileOut)
async def update_profile(
    profile_id: str, body: ProfileUpdate, account: Account, db: DbSession
) -> ProfileOut:
    profile = await owned(db, account, profile_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("name") is not None:
        profile.name = changes["name"]
    if changes.get("avatar") is not None:
        profile.avatar = changes["avatar"]
    if changes.get("kids") is not None:
        profile.kids = changes["kids"]
        profile.max_age = KIDS_MAX_AGE if profile.kids else None
        # Back to the default for the new kind of profile: circles off for kids (D-077).
        profile.circles_enabled = None
    if changes.get("data_mode") is not None:
        profile.data_mode = changes["data_mode"]
    if body.preferences is not None:
        profile.preferences = body.preferences.model_dump()
    if changes.get("onboarded") is not None:
        profile.onboarded = changes["onboarded"]
    if changes.get("circles") is not None:
        profile.circles_enabled = changes["circles"]
    await db.commit()
    return sessions.profile_out(profile)


@router.delete("/{profile_id}", status_code=204)
async def delete_profile(profile_id: str, account: Account, db: DbSession) -> None:
    profile = await owned(db, account, profile_id)
    count = await db.scalar(
        select(func.count()).select_from(Profile).where(Profile.user_id == account.user.id)
    )
    if (count or 0) <= 1:
        raise AppError("LAST_PROFILE", "An account needs at least one profile.", 409)
    # Sessions watching as this profile fall back to "Who's watching?" (FK ON DELETE SET NULL);
    # its watchlist, progress and merges go with it (ON DELETE CASCADE).
    # Its ratings leave each title's average too (D-141).
    await withdraw_ratings(db, profile=profile.id)
    await db.delete(profile)
    await db.commit()


@router.post("/{profile_id}/select", response_model=SessionInfo)
async def select_profile(profile_id: str, account: Account, db: DbSession) -> SessionInfo:
    profile = await owned(db, account, profile_id)
    account.session.profile_id = profile.id
    await db.commit()
    return await sessions.info(db, account.user, profile.id)

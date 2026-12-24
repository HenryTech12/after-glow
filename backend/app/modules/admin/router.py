"""Studio access (spec 8.16, 13): who holds which role, and admins changing roles."""

import base64
import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, BeforeValidator, Field
from sqlalchemy import delete, func, select, tuple_

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession
from app.core.errors import AppError
from app.core.validation import fail
from app.modules.admin.models import ROLES, UserRole
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.auth.deps import Account, SignedIn, mfa_fresh, require_roles
from app.modules.auth.mfa import backup_codes_left
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/studio", tags=["studio"])

Role = Literal["admin", "editor", "moderator", "creator"]


class StudioMe(BaseModel):
    roles: list[Role]
    mfa_enabled: bool
    # Staff actions are open now (a TOTP check within MFA_MAX_AGE_HOURS on this session).
    mfa_fresh: bool
    # Unused backup codes (0 when two-step sign-in is off).
    mfa_backup_codes_left: int


class StudioUser(BaseModel):
    id: str
    email: str
    display_name: str
    created_at: datetime
    roles: list[Role]


class StudioUsers(BaseModel):
    items: list[StudioUser]
    next_cursor: str | None


def _roles(value: object) -> object:
    if not isinstance(value, list) or any(r not in ROLES for r in value):
        raise fail("Unknown role.")
    return value


class RolesIn(BaseModel):
    roles: Annotated[list[Role], BeforeValidator(_roles), Field(max_length=len(ROLES) * 2)]


def _cursor(user: User) -> str:
    raw = f"{user.created_at.isoformat()}|{user.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode()


def _uncursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        at, _, key = base64.urlsafe_b64decode(cursor.encode()).decode().partition("|")
        return datetime.fromisoformat(at), uuid.UUID(key)
    except ValueError as exc:
        raise AppError("BAD_CURSOR", "That page link is not valid.", 400) from exc


@router.get("/me", response_model=StudioMe)
async def studio_me(account: Account, db: DbSession, settings: AppSettings) -> StudioMe:
    return StudioMe(
        roles=await sessions.roles_of(db, account.user.id),
        mfa_enabled=account.user.mfa_enabled,
        mfa_fresh=mfa_fresh(account.session, settings),
        mfa_backup_codes_left=await backup_codes_left(db, account.user),
    )


@router.get("/users", response_model=StudioUsers)
async def list_users(
    db: DbSession,
    _: Annotated[SignedIn, require_roles("admin")],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> StudioUsers:
    query = select(User).order_by(User.created_at, User.id).limit(limit + 1)
    if cursor:
        at, key = _uncursor(cursor)
        query = query.where(tuple_(User.created_at, User.id) > tuple_(at, key))
    users = (await db.scalars(query)).all()
    page, more = users[:limit], len(users) > limit
    roles: dict[uuid.UUID, list[str]] = {u.id: [] for u in page}
    for row in await db.scalars(select(UserRole).where(UserRole.user_id.in_(roles.keys()))):
        roles[row.user_id].append(row.role)
    return StudioUsers(
        items=[
            StudioUser(
                id=str(u.id),
                email=u.email,
                display_name=u.display_name,
                created_at=u.created_at,
                roles=sorted(roles[u.id]),
            )
            for u in page
        ],
        next_cursor=_cursor(page[-1]) if more and page else None,
    )


@router.put("/users/{user_id}/roles", response_model=StudioUser)
async def set_roles(
    user_id: str,
    body: RolesIn,
    db: DbSession,
    response: Response,
    settings: AppSettings,
    admin: Annotated[SignedIn, require_roles("admin")],
) -> StudioUser:
    try:
        target = await db.get(User, uuid.UUID(user_id))
    except ValueError:
        target = None
    if target is None:
        raise AppError("USER_NOT_FOUND", "That user was not found.", 404)
    wanted = sorted(set(body.roles))
    before = await sessions.roles_of(db, target.id)
    if target.id == admin.user.id and "admin" not in wanted:
        raise AppError("LAST_ADMIN", "You can’t remove your own admin role here.", 409)
    if "admin" in before and "admin" not in wanted:
        admins = await db.scalar(
            select(func.count()).select_from(UserRole).where(UserRole.role == "admin")
        )
        if (admins or 0) <= 1:
            raise AppError("LAST_ADMIN", "Studio needs at least one admin.", 409)
    await db.execute(delete(UserRole).where(UserRole.user_id == target.id))
    db.add_all(UserRole(user_id=target.id, role=r, granted_by=admin.user.id) for r in wanted)
    await record(
        db,
        actor=admin.user.id,
        action="roles.set",
        target_type="user",
        target_id=str(target.id),
        details={"before": before, "after": wanted},
    )
    if before != wanted:
        # New rights, new tokens (D-066): the user's other sessions end; an admin changing their
        # own roles stays signed in here under a new token.
        if target.id == admin.user.id:
            await sessions.revoke_all(db, target.id, keep=admin.session.id)
            await sessions.rotate(db, response, settings, admin.session)
        else:
            await sessions.revoke_all(db, target.id)
    await db.commit()
    # A staff role granted to an account without two-step sign-in stays unusable until they
    # turn it on: require_roles checks a fresh TOTP check on every staff request.
    return StudioUser(
        id=str(target.id),
        email=target.email,
        display_name=target.display_name,
        created_at=target.created_at,
        roles=wanted,
    )

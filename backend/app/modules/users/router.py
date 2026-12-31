"""Account settings and management (spec 8.15, 13): settings, data export, deletion."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Body, Request, Response
from pydantic import BaseModel
from sqlalchemy import select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession
from app.core.errors import field_errors
from app.core.security import verify_password
from app.modules.audit.service import record
from app.modules.auth import emails, sessions, tokens
from app.modules.auth.deps import Account
from app.modules.auth.schemas import DeletionScheduled, ProfileOut, UserOut
from app.modules.circles import service as circles
from app.modules.circles.schemas import CircleExport
from app.modules.library import service as library
from app.modules.library.schemas import Library
from app.modules.profiles.models import Profile
from app.modules.users import export as account_export
from app.modules.users import settings as account_settings
from app.modules.users.settings import AccountSettings

router = APIRouter(prefix=f"{API_PREFIX}/me", tags=["account"])

# Time to change one's mind (D-066): the account is erased after this, by the purge task.
DELETION_GRACE = timedelta(days=7)


class AccountExport(BaseModel):
    exported_at: datetime
    user: UserOut
    profiles: list[ProfileOut]
    libraries: dict[str, Library]
    settings: AccountSettings
    roles: list[str]
    circles: CircleExport
    # Every table's rows about the person (D-134), by table name.
    records: dict[str, list[dict[str, Any]]]
    # Columns left out of `records`, and what they are: credentials and private storage keys.
    withheld: dict[str, str]


class DeleteAccountIn(BaseModel):
    email: str = ""
    password: str = ""


@router.get("/settings", response_model=AccountSettings)
async def get_settings(account: Account, db: DbSession) -> AccountSettings:
    return await account_settings.load(db, account.user.id)


@router.put("/settings", response_model=AccountSettings)
async def put_settings(
    account: Account, db: DbSession, body: Annotated[dict[str, Any], Body()]
) -> AccountSettings:
    saved = await account_settings.save(db, account.user.id, body)
    await db.commit()
    return saved


@router.get("/export", response_model=AccountExport)
async def export_data(account: Account, db: DbSession, settings: AppSettings) -> AccountExport:
    """Everything we hold about the account, as JSON (spec 13: export data). `records` has
    every table with rows about the person (D-134); only credentials and private storage keys
    are withheld, and they are named in `withheld`."""
    user = account.user
    profiles = (
        await db.scalars(
            select(Profile).where(Profile.user_id == user.id).order_by(Profile.created_at)
        )
    ).all()
    return AccountExport(
        exported_at=datetime.now(UTC),
        user=await sessions.user_out(db, user),
        profiles=[sessions.profile_out(p) for p in profiles],
        libraries={str(p.id): await library.load(db, p.id) for p in profiles},
        settings=await account_settings.load(db, user.id),
        roles=await sessions.roles_of(db, user.id),
        circles=await circles.export(db, settings, user.id),
        records=await account_export.collect(db, user.id),
        withheld=account_export.withheld(),
    )


@router.delete("", response_model=DeletionScheduled, status_code=202)
async def delete_account(
    body: DeleteAccountIn,
    account: Account,
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
) -> DeletionScheduled:
    """Sets the account to be deleted in 7 days and signs it out everywhere. The email carries a
    link that keeps it; after the grace period the purge task erases everything. The caller
    types the account's email (and its password, when it has one) to confirm."""
    user = account.user
    if body.email.strip().lower() != user.email.lower():
        raise field_errors({"email": "Type your account’s email to confirm."})
    if user.password_hash and not verify_password(body.password, user.password_hash):
        raise field_errors({"password": "Your password is not right."})
    user.delete_after = datetime.now(UTC) + DELETION_GRACE
    await sessions.revoke_all(db, user.id)
    token, _expires = await tokens.issue(db, user, "undelete")
    await record(
        db,
        actor=user.id,
        action="account.deletion_scheduled",
        target_type="user",
        target_id=str(user.id),
        details={"delete_after": user.delete_after.isoformat()},
    )
    await db.flush()
    when = user.delete_after
    await emails.send(
        request,
        db,
        settings,
        user,
        "deletion_scheduled",
        f"/restore?token={token}",
        when,
        extra={"date": f"{when.day} {when:%B %Y}"},
    )
    sessions.clear_cookie(response, settings)
    sessions.drop_csrf(response)
    return DeletionScheduled(delete_after=when)

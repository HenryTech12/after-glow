"""Operator commands.

- `python -m app.cli grant-role <email> <role>` gives a role to an existing account (how the
  first admin is made; after that, admins manage roles in Studio). Audit-logged.
- `python -m app.cli seed-catalogue` loads the original placeholder catalogue (development,
  tests, previews; refused in production, D-064).
"""

import argparse
import asyncio
import sys

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.redis import create_redis
from app.modules.admin.models import ROLES, UserRole
from app.modules.audit.service import record
from app.modules.auth.sessions import revoke_all
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.seed import load_seed
from app.modules.users.models import User


async def grant_role(email: str, role: str) -> str:
    engine = create_async_engine(get_settings().database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = (await db.scalars(select(User).where(User.email == email.strip()))).first()
            if user is None:
                return f"No account with the email {email}."
            held = set(await db.scalars(select(UserRole.role).where(UserRole.user_id == user.id)))
            if role in held:
                return f"{email} already has the {role} role."
            db.add(UserRole(user_id=user.id, role=role))
            await record(
                db,
                actor=None,
                action="roles.granted_cli",
                target_type="user",
                target_id=str(user.id),
                details={"role": role},
            )
            # New rights, new sessions (D-066): the account signs in again.
            await revoke_all(db, user.id)
            await db.commit()
            return f"Gave {email} the {role} role. They need to sign in again."
    finally:
        await engine.dispose()


async def seed_catalogue() -> str:
    settings = get_settings()
    if settings.is_production:
        return "Refused: the placeholder catalogue never goes to production (D-064)."
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            added = await load_seed(db)
            await db.commit()
    finally:
        await engine.dispose()
    redis = create_redis(settings)
    try:
        await invalidate(redis)
    finally:
        await redis.aclose()
    return f"Loaded the placeholder catalogue: {added} new titles."


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    grant = commands.add_parser("grant-role", help="give a role to an existing account")
    grant.add_argument("email")
    grant.add_argument("role", choices=sorted(ROLES))
    commands.add_parser("seed-catalogue", help="load the placeholder catalogue (not production)")
    args = parser.parse_args(argv)
    if args.command == "seed-catalogue":
        message = asyncio.run(seed_catalogue())
        print(message)
        return 0 if message.startswith("Loaded") else 1
    message = asyncio.run(grant_role(args.email, args.role))
    print(message)
    return 0 if message.startswith("Gave") or "already" in message else 1


if __name__ == "__main__":
    sys.exit(main())

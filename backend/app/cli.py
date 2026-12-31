"""Operator commands.

- `python -m app.cli grant-role <email> <role>` gives a role to an existing account (how the
  first admin is made; after that, admins manage roles in Studio). Audit-logged.
- `python -m app.cli seed-catalogue` loads the original placeholder catalogue (development,
  tests, previews; refused in production, D-088).
- `python -m app.cli create-test-user <email> --password … [--name …] [--role …]
  [--totp-secret …]` makes a verified account with one profile, for end-to-end tests and
  previews, without the sign-up email (refused in production, D-069). The profile is already
  onboarded unless `--not-onboarded`. With `--totp-secret`
  (base32) two-step sign-in is already on with that secret, so a test can compute the codes.
- `python -m app.cli storage-buckets` creates the private buckets if missing (development and
  tests; refused in staging and production, where buckets are made in the dashboard).
- `python -m app.cli storage-cors` sets the uploads bucket's CORS rule (R2): the exact origins in
  STORAGE_CORS_ORIGINS, PUT only, ETag exposed (D-070). MinIO has no per-bucket CORS: set
  MINIO_API_CORS_ALLOW_ORIGIN to the same origins instead.
- `python -m app.cli storage-check` runs the multipart checksum flow against the configured
  storage (R2 once its buckets exist) and reports each step: part checksums accepted, a
  tampered part and a part without its checksum refused, the composite checksum matching,
  ranged and unsigned reads, CORS, the media bucket, clean-up. Exit 1 if any step fails.
- `python -m app.cli sample-cut <slug> <video> [--wait s] [--episode S1E2]` gives a seeded
  title (or a series' episode, D-079) a real encoded cut through the running workers and waits
  until it plays (development and tests; refused in
  staging and production, D-077). The live-build Lighthouse gate uses it for /watch.
- `python -m app.cli seed-demo-dashboard <email> [--title slug …] [--count 4] [--clear]` gives
  that account's producer dashboard 90 days of made-up figures for published titles, shown
  labelled as demo, never mixed with real viewing (D-090). Refused in production.
- `python -m app.cli encode-report <video> [--json]` encodes a local file through the whole
  plan (sandbox, presets, ladder, storage) without touching the database, and reports encode
  time per minute of video, size and bitrates per rendition, GB per hour of viewing at each
  quality, and for a `--film-minutes` film (default 120) the hours to publishable and to
  complete and the CPU-hours (D-071, D-072).
"""

import argparse
import asyncio
import base64
import binascii
import json
import sys
from datetime import UTC, datetime

from pydantic_core import PydanticCustomError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core import validation
from app.core.config import get_settings
from app.core.redis import create_redis
from app.core.security import encrypt, hash_password
from app.integrations.storage import Storage, StorageError
from app.modules.admin.models import ROLES, UserRole
from app.modules.audit.service import record
from app.modules.auth.sessions import revoke_all
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.seed import load_seed
from app.modules.profiles.models import Profile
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
        return "Refused: the placeholder catalogue never goes to production (D-088)."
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


async def seed_demo_dashboard(email: str, slugs: list[str], count: int, clear: bool) -> str:
    from app.modules.producer.demo import DemoRefused, clear_demo_for, seed_demo

    settings = get_settings()
    if settings.is_production:
        return "Refused: demo figures never go to production (D-090)."
    if not 1 <= count <= 20:
        return "Refused: --count is 1 to 20."
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            try:
                message = await (
                    clear_demo_for(db, email) if clear else seed_demo(db, email, slugs, count)
                )
            except DemoRefused as refused:
                return f"Refused: {refused}"
            await db.commit()
    finally:
        await engine.dispose()
    return message


class Refused(Exception):
    """A command that will not run as asked; the message says why."""


async def create_test_user(
    email: str,
    password: str,
    name: str,
    roles: list[str],
    totp_secret: str | None,
    onboarded: bool = True,
) -> dict[str, str]:
    settings = get_settings()
    if settings.is_production:
        raise Refused("Refused: test accounts are never made in production (D-069).")
    email = email.strip().lower()
    try:
        validation.new_password(password)
        name = validation.display_name(name)
    except PydanticCustomError as exc:
        raise Refused(str(exc)) from exc
    if totp_secret is not None:
        try:
            base64.b32decode(totp_secret + "=" * (-len(totp_secret) % 8), casefold=False)
        except (binascii.Error, ValueError) as exc:
            raise Refused("--totp-secret must be base32 (A-Z, 2-7).") from exc
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            if (await db.scalars(select(User.id).where(User.email == email))).first():
                raise Refused(f"{email} already has an account.")
            user = User(
                email=email,
                display_name=name,
                password_hash=hash_password(password),
                email_verified_at=datetime.now(UTC),
                mfa_secret_enc=(
                    encrypt(settings.data_encryption_key, totp_secret) if totp_secret else None
                ),
            )
            db.add(user)
            await db.flush()
            db.add(Profile(user_id=user.id, name=name[:20], onboarded=onboarded))
            db.add_all(UserRole(user_id=user.id, role=r) for r in sorted(set(roles)))
            await record(
                db,
                actor=None,
                action="user.created_for_tests_cli",
                target_type="user",
                target_id=str(user.id),
                details={"roles": sorted(set(roles)), "mfa": bool(totp_secret)},
            )
            await db.commit()
            return {"user_id": str(user.id), "email": email}
    finally:
        await engine.dispose()


def storage_command(command: str) -> int:
    """Object storage setup (D-070). Buckets in production are made in the provider's dashboard
    (RUNBOOK); their CORS rule is applied here, from STORAGE_CORS_ORIGINS."""
    settings = get_settings()
    storage = Storage(settings)
    if command == "storage-buckets":
        if settings.environment in ("staging", "production"):
            print("Refused: make deployed buckets in the provider's dashboard.", file=sys.stderr)
            return 1
        storage.ensure_buckets()
        print(f"Buckets ready: {storage.uploads_bucket}, {storage.media_bucket}")
        return 0
    try:
        rule = storage.apply_cors(settings.storage_origins)
    except (ValueError, StorageError) as err:
        hint = ""
        if isinstance(err, StorageError) and err.code == "NotImplemented":
            hint = " (MinIO: set MINIO_API_CORS_ALLOW_ORIGIN to the same origins instead)"
        print(f"Refused: {err}{hint}", file=sys.stderr)
        return 1
    print(json.dumps(rule))
    return 0


def storage_check() -> int:
    from app.integrations.storage.check import format_steps, run_check

    settings = get_settings()
    steps = run_check(Storage(settings), settings)
    print(format_steps(steps, settings))
    return 0 if all(s.ok for s in steps) else 1


def encode_report_command(path: str, as_json: bool, film_minutes: float = 120) -> int:
    from pathlib import Path

    from app.modules.video_processing.report import encode_report, format_report

    report = encode_report(Path(path), get_settings(), film_minutes)
    print(json.dumps(report, indent=2) if as_json else format_report(report))
    return 0


def stt_eval_command(folder: str, models: list[str], as_json: bool) -> int:
    from pathlib import Path

    from app.modules.subtitles.evaluate import ManifestError, format_report, run

    try:
        report = run(Path(folder), get_settings(), models or None)
    except ManifestError as err:
        print(err, file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2, ensure_ascii=False) if as_json else format_report(report))
    return 0


def stt_eval_sample_command(folder: str, per_language: int, languages: list[str]) -> int:
    from pathlib import Path

    from app.modules.subtitles.fleurs import fetch

    count = fetch(Path(folder), per_language, languages or None)
    print(f"{count} clips, manifest.tsv and CREDITS.md in {folder}")
    return 0


def email_domain_check(domain: str | None) -> int:
    from app.modules.email.domain_check import DnsPythonResolver, check, report

    name = domain or get_settings().email_from_address.rpartition("@")[2]
    findings = check(name, DnsPythonResolver())
    print(report(name, findings))
    return 1 if any(f.state == "fail" for f in findings) else 0


def email_status() -> int:
    from datetime import UTC, datetime

    from redis import Redis

    from app.modules.email import quota

    settings = get_settings()
    redis: Redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        s = quota.status(redis, settings, datetime.now(UTC))
    finally:
        redis.close()
    words = {
        "ok": "Normal: every kind of email is going out.",
        "near": f"Near the cap (past {settings.email_cap_warn_percent}%): still sending.",
        "party_only": "Digests and other low-priority email wait for tomorrow.",
        "security_only": "Only security email goes out until the reset.",
    }
    print(f"{s.day}: {s.sent} of {s.cap} sent ({s.percent}%). {words[s.level]}")
    print(f"Low-priority sends left today: {s.bulk_left}; party sends left: {s.party_left}.")
    print(f"Resets at {s.resets_at:%H:%M} UTC.")
    return 0


def vapid_keys() -> int:
    from app.integrations.push import generate_vapid_keys

    public, private = generate_vapid_keys()
    print("Put these in the API's environment (the private key is a secret: never commit it):")
    print(f"VAPID_PUBLIC_KEY={public}")
    print(f"VAPID_PRIVATE_KEY={private}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    grant = commands.add_parser("grant-role", help="give a role to an existing account")
    grant.add_argument("email")
    grant.add_argument("role", choices=sorted(ROLES))
    commands.add_parser("seed-catalogue", help="load the placeholder catalogue (not production)")
    test_user = commands.add_parser(
        "create-test-user", help="a verified account for tests and previews (not production)"
    )
    commands.add_parser(
        "storage-buckets", help="create the private buckets if missing (development and tests)"
    )
    commands.add_parser(
        "storage-cors",
        help="set the uploads bucket's CORS rule: STORAGE_CORS_ORIGINS, PUT only, ETag exposed",
    )
    commands.add_parser(
        "storage-check", help="run the multipart checksum flow against the configured storage"
    )
    demo = commands.add_parser(
        "seed-demo-dashboard",
        help="made-up producer dashboard figures for one account, labelled demo (not production)",
    )
    demo.add_argument("email")
    demo.add_argument("--title", action="append", default=[], help="a published title's slug")
    demo.add_argument("--count", type=int, default=4, help="how many titles without --title")
    demo.add_argument("--clear", action="store_true", help="remove the demo figures instead")
    report = commands.add_parser(
        "encode-report", help="encode a local video through the whole plan and measure it"
    )
    report.add_argument("video")
    report.add_argument("--json", action="store_true")
    report.add_argument("--film-minutes", type=float, default=120)
    stt_eval = commands.add_parser(
        "stt-eval",
        help="word error rate per language for each speech-to-text model in the sandbox image",
    )
    stt_eval.add_argument("folder", help="a folder with manifest.tsv and the clips it names")
    stt_eval.add_argument("--model", action="append", default=[], help="only this model")
    stt_eval.add_argument("--json", action="store_true")
    cut = commands.add_parser(
        "sample-cut",
        help="encode a local video as a seeded title's cut through the workers (not production)",
    )
    cut.add_argument("slug")
    cut.add_argument("video")
    cut.add_argument("--wait", type=float, default=600, help="seconds to wait for publish")
    cut.add_argument("--episode", default=None, help="for a series: S1E2, or an episode id")
    commands.add_parser(
        "requests-tick",
        help="run the film request arrivals check once (the beat runs it every minute)",
    )
    domain = commands.add_parser(
        "email-domain-check",
        help="check the sending domain's SPF, DKIM and DMARC for Brevo, in plain language",
    )
    domain.add_argument(
        "domain", nargs="?", default=None, help="defaults to EMAIL_FROM_ADDRESS's domain"
    )
    commands.add_parser("email-status", help="today's email sends against the daily cap")
    commands.add_parser(
        "vapid-keys", help="make a web push key pair (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)"
    )
    sample = commands.add_parser(
        "stt-eval-sample", help="fetch a small FLEURS (CC BY 4.0) set for stt-eval"
    )
    sample.add_argument("folder")
    sample.add_argument("--per-language", type=int, default=10)
    sample.add_argument("--language", action="append", default=[], help="en, yo, ha or ig")
    test_user.add_argument("email")
    test_user.add_argument("--password", required=True)
    test_user.add_argument("--name", default="Test viewer")
    test_user.add_argument("--role", action="append", default=[], choices=sorted(ROLES))
    test_user.add_argument("--totp-secret", default=None)
    test_user.add_argument(
        "--not-onboarded",
        action="store_true",
        help="leave the profile's onboarding (genres, regions, languages) to do",
    )
    args = parser.parse_args(argv)
    if args.command == "create-test-user":
        try:
            made = asyncio.run(
                create_test_user(
                    args.email,
                    args.password,
                    args.name,
                    args.role,
                    args.totp_secret,
                    onboarded=not args.not_onboarded,
                )
            )
        except Refused as refused:
            print(refused, file=sys.stderr)
            return 1
        print(json.dumps(made))
        return 0
    if args.command == "storage-check":
        return storage_check()
    if args.command == "email-domain-check":
        return email_domain_check(args.domain)
    if args.command == "email-status":
        return email_status()
    if args.command == "vapid-keys":
        return vapid_keys()
    if args.command == "stt-eval":
        return stt_eval_command(args.folder, args.model, args.json)
    if args.command == "stt-eval-sample":
        return stt_eval_sample_command(args.folder, args.per_language, args.language)
    if args.command == "sample-cut":
        from app.modules.uploads.sample import SampleRefused, sample_cut

        try:
            print(asyncio.run(sample_cut(args.slug, args.video, args.wait, episode=args.episode)))
        except SampleRefused as refused:
            print(refused, file=sys.stderr)
            return 1
        return 0
    if args.command == "requests-tick":
        from app.workers.tasks.requests import run_arrivals

        print(json.dumps(asyncio.run(run_arrivals())))
        return 0
    if args.command == "seed-demo-dashboard":
        message = asyncio.run(seed_demo_dashboard(args.email, args.title, args.count, args.clear))
        print(message, file=sys.stdout if message.startswith(("Seeded", "Removed")) else sys.stderr)
        return 0 if message.startswith(("Seeded", "Removed")) else 1
    if args.command == "encode-report":
        return encode_report_command(args.video, args.json, args.film_minutes)
    if args.command in ("storage-buckets", "storage-cors"):
        return storage_command(args.command)
    if args.command == "seed-catalogue":
        message = asyncio.run(seed_catalogue())
        print(message)
        return 0 if message.startswith("Loaded") else 1
    message = asyncio.run(grant_role(args.email, args.role))
    print(message)
    return 0 if message.startswith("Gave") or "already" in message else 1


if __name__ == "__main__":
    sys.exit(main())

"""What "Export my data" contains (spec 13, D-134): every table that holds data about a person.

Each column that refers to a person (a foreign key to `users` or `profiles`, or a column named
like one) has one role, and `tests/test_account_export.py` fails when a new one has none:

- **owner**: the row is about this person, so it is exported (secret columns withheld).
- **actor**: the person did something to a row about someone else or about the catalogue, as
  staff, a host or an inviter. The row isn't exported, and the column is dropped from rows that
  are: it would name another person. What staff did is in the audit log section.
- **other**: the column names someone else in a row this person owns (their block list, say). It
  is kept in the row, never used to find rows: that would show people who blocked them, say.

A table without a person column but whose rows belong to an exported row (a ticket pack bought
with the person's payment) is listed in `VIA`. Tables kept out on purpose are in `NOT_EXPORTED`
with the reason.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import Column, ColumnElement, Table, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.models  # noqa: F401  (every module's tables)
from app.core.db import Base

Role = Literal["owner", "actor", "other"]

PERSON_COLUMNS: dict[str, Role] = {
    "users.id": "owner",
    "profiles.user_id": "owner",
    # Accounts and sign-in
    "sessions.user_id": "owner",
    "sessions.profile_id": "owner",
    "oauth_accounts.user_id": "owner",
    "email_tokens.user_id": "owner",
    "mfa_backup_codes.user_id": "owner",
    "user_roles.user_id": "owner",
    "user_roles.granted_by": "actor",
    "user_settings.user_id": "owner",
    "guest_merges.profile_id": "owner",
    "email_events.user_id": "owner",
    "notification_prefs.user_id": "owner",
    "notifications.user_id": "owner",
    "email_digest_items.user_id": "owner",
    "known_devices.user_id": "owner",
    "push_subscriptions.user_id": "owner",
    "push_subscriptions.profile_id": "owner",
    "audit_logs.actor_id": "owner",
    # Library and viewing
    "watchlist_items.profile_id": "owner",
    "watch_progress.profile_id": "owner",
    "playback_sessions.user_id": "owner",
    "playback_sessions.profile_id": "owner",
    "watermark_codes.user_id": "owner",
    "watermark_codes.profile_id": "owner",
    # Movie Circles and blocks
    "circle_comments.user_id": "owner",
    "circle_comments.profile_id": "owner",
    "circle_comments.moderated_by": "actor",
    "circle_likes.user_id": "owner",
    "circle_reports.reporter_id": "owner",
    "circle_bans.user_id": "owner",
    "circle_bans.banned_by": "actor",
    "circle_blocked_words.added_by": "actor",
    "user_blocks.blocker_id": "owner",
    "user_blocks.blocked_id": "other",
    # Watch parties
    "parties.host_user_id": "owner",
    "parties.host_profile_id": "owner",
    "party_members.user_id": "owner",
    "party_members.profile_id": "owner",
    "party_invites.user_id": "owner",
    "party_invites.invited_by": "actor",
    "party_messages.user_id": "owner",
    "party_messages.profile_id": "owner",
    "party_messages.moderated_by": "actor",
    "party_message_reports.reporter_id": "owner",
    "party_reminders.user_id": "owner",
    # Payments and premieres
    "payments.user_id": "owner",
    "subscriptions.user_id": "owner",
    "premiere_tickets.user_id": "owner",
    "premiere_blocks.user_id": "owner",
    "premiere_blocks.created_by": "actor",
    "refunds.requested_by": "actor",
    "premieres.updated_by": "actor",
    # Producer trust
    "piracy_reports.reporter_id": "owner",
    "restriction_appeals.user_id": "owner",
    "restriction_appeals.decided_by": "actor",
    "restriction_appeals.created_by": "actor",
    "takedown_cases.requested_by": "actor",
    "takedown_events.actor_id": "actor",
    "monitor_hits.reviewed_by": "actor",
    "title_protection.updated_by": "actor",
    "watch_flags.flagged_by": "actor",
    "watch_flags.cleared_by": "actor",
    # Food ordering
    "food_links.user_id": "owner",
    "food_orders.user_id": "owner",
    # Producers: applications, licences, uploads, payouts
    "producer_applications.user_id": "owner",
    "producer_applications.decided_by": "actor",
    "licence_acceptances.user_id": "owner",
    "upload_sessions.user_id": "owner",
    "media_assets.uploaded_by": "actor",
    "titles.created_by": "actor",
    "titles.submitted_by": "actor",
    "subtitle_tracks.created_by": "actor",
    "subtitle_tracks.reviewed_by": "actor",
    "title_revenue_terms.updated_by": "actor",
    "payout_accounts.user_id": "owner",
    "payout_lines.producer_id": "owner",
    "payout_earnings.producer_id": "owner",
    "payout_blocklist.user_id": "owner",
    "payout_blocklist.blocked_by": "actor",
    "payout_runs.prepared_by": "actor",
    "payout_runs.approved_by": "actor",
    "producer_ledger.producer_id": "owner",
    "demo_producer_days.user_id": "owner",
    "demo_producer_scenes.user_id": "owner",
    "demo_producer_titles.user_id": "owner",
    "ad_revenue.recorded_by": "actor",
    "ads.created_by": "actor",
    # Film requests
    "film_requests.user_id": "owner",
    # Community (D-135 to D-140). A group is everyone's: the person gets their membership, posts,
    # votes, replies and watchlist picks; the group's own row (with its invite link) is not
    # theirs to take. Who removed a post or decided a report is left out, as is whom a report
    # was about (the report keeps what was reported).
    "community_groups.created_by": "actor",
    "group_members.user_id": "owner",
    "group_members.profile_id": "owner",
    "group_posts.user_id": "owner",
    "group_posts.profile_id": "owner",
    "group_posts.removed_by": "actor",
    "group_poll_votes.user_id": "owner",
    "group_debate_votes.user_id": "owner",
    "group_debate_replies.user_id": "owner",
    "group_debate_replies.profile_id": "owner",
    "group_debate_replies.removed_by": "actor",
    "group_watchlist.user_id": "owner",
    "follows.follower_id": "owner",
    "follows.followed_id": "other",
    "user_mutes.muter_id": "owner",
    "user_mutes.muted_id": "other",
    "title_ratings.user_id": "owner",
    "title_ratings.profile_id": "owner",
    "title_reviews.user_id": "owner",
    "title_reviews.profile_id": "owner",
    "title_reviews.removed_by": "actor",
    "community_reports.user_id": "owner",
    "community_reports.target_user_id": "actor",
    "community_reports.decided_by": "actor",
}


@dataclass(frozen=True)
class Via:
    """Rows found through an exported parent row: `column` holds the parent's `parent_column`."""

    column: str
    parent: str
    parent_column: str = "id"


VIA: dict[str, Via] = {
    "party_ticket_packs": Via("payment_id", "payments"),
    "payment_events": Via("reference", "payments", "reference"),
    "payout_transfers": Via("line_id", "payout_lines"),
    "watch_flags": Via("session_id", "playback_sessions"),
}

# Tables that point at an exported table but are kept out, and why.
NOT_EXPORTED: dict[str, str] = {
    "media_assets": "The stored film files of the catalogue; a producer's own uploads are in "
    "upload_sessions.",
    "party_codes": "The party's join codes: secrets that let people in, not data about anyone.",
    "refunds": "Refunds are in the payment rows (refund_state, refunded_kobo); the refund rows "
    "carry staff notes and identities.",
    "signup_requests": "Unverified sign-ups, keyed by email and not yet an account; deleted when "
    "used or after a day.",
    "takedown_events": "A case's history; a reporter's own reports are in piracy_reports.",
}

# Columns never exported: credentials, or keys to private storage. Each is named in the export.
WITHHELD: dict[str, str] = {
    "users.password_hash": "password (stored only as a hash)",
    "users.mfa_secret_enc": "two-step secret",
    "users.mfa_pending_enc": "two-step secret being set up",
    "sessions.token_hash": "sign-in token",
    "email_tokens.token_hash": "email link token",
    "mfa_backup_codes.code_hash": "backup code",
    "food_links.access_enc": "Chowdeck access token",
    "food_links.refresh_enc": "Chowdeck refresh token",
    "payout_accounts.account_number_enc": "full bank account number (the last 4 digits are in "
    "payout_lines)",
    "playback_sessions.key_hash": "playback key",
    "restriction_appeals.token_hash": "appeal link token",
    "subscriptions.email_token_enc": "Paystack subscription management token",
    "upload_sessions.storage_key": "private storage location",
    "upload_sessions.storage_upload_id": "private storage upload id",
    "party_invites.email_hash": "hashed invite email",
    "known_devices.device_hash": "browser identifier (stored only as a hash)",
    "push_subscriptions.endpoint": "push address of the browser (a capability URL)",
    "push_subscriptions.p256dh_key": "push encryption key",
    "push_subscriptions.auth_secret": "push encryption secret",
}

# Column names that look like secrets but aren't, in exported tables.
NOT_SECRET = {
    "playback_sessions.network_hash",  # a keyed hash of the network; no way back to the address
    "watermark_codes.network_hash",
    "licence_acceptances.text_sha256",  # the agreement text's checksum
}


def _tables() -> dict[str, Table]:
    return dict(Base.metadata.tables)


def owner_columns() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for key, role in PERSON_COLUMNS.items():
        if role == "owner":
            table, column = key.split(".")
            out.setdefault(table, []).append(column)
    return out


def dropped_columns(table: str) -> set[str]:
    """Columns left out of an exported row: other people as actors, and secrets."""
    actors = {
        k.split(".")[1]
        for k, r in PERSON_COLUMNS.items()
        if r == "actor" and k.startswith(f"{table}.")
    }
    secrets = {k.split(".")[1] for k in WITHHELD if k.startswith(f"{table}.")}
    return actors | secrets


def _json(value: Any) -> Any:
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, bytes):
        return None
    return value


def _rows(table: Table, rows: Iterable[Any]) -> list[dict[str, Any]]:
    drop = dropped_columns(table.name)
    names = [c.name for c in table.columns if c.name not in drop]
    return [{n: _json(getattr(r, n)) for n in names} for r in rows]


def _order(table: Table) -> list[Column[Any]]:
    for name in ("created_at", "started_at", "issued_at", "accepted_at", "day", "id"):
        if name in table.c:
            return [table.c[name]]
    return []


async def collect(db: AsyncSession, user_id: uuid.UUID) -> dict[str, list[dict[str, Any]]]:
    """Every exported table's rows about the person, by table name."""
    tables = _tables()
    profile_ids = list(
        (
            await db.scalars(
                select(tables["profiles"].c.id).where(tables["profiles"].c.user_id == user_id)
            )
        ).all()
    )
    raw: dict[str, list[Any]] = {}
    for name, columns in sorted(owner_columns().items()):
        if name == "audit_logs":
            continue
        table = tables[name]
        conds: list[ColumnElement[bool]] = []
        for column in columns:
            target = next(iter(table.c[column].foreign_keys), None)
            is_profile = (
                target.column.table.name == "profiles" if target else column.endswith("profile_id")
            )
            if is_profile:
                if profile_ids:
                    conds.append(table.c[column].in_(profile_ids))
            else:
                conds.append(table.c[column] == user_id)
        if not conds:
            raw[name] = []
            continue
        raw[name] = list(
            (await db.execute(select(table).where(or_(*conds)).order_by(*_order(table)))).all()
        )

    for name, via in VIA.items():
        table = tables[name]
        keys = [getattr(r, via.parent_column) for r in raw.get(via.parent, [])]
        keys = [k for k in keys if k is not None]
        if not keys:
            raw[name] = []
            continue
        # The parent column's type may differ (watch_flags.session_id is text): compare as is.
        raw[name] = list(
            (
                await db.execute(
                    select(table).where(table.c[via.column].in_(keys)).order_by(*_order(table))
                )
            ).all()
        )

    out = {name: _rows(tables[name], rows) for name, rows in raw.items()}
    out["audit_logs"] = await _audit(db, user_id)
    return out


async def _audit(db: AsyncSession, user_id: uuid.UUID) -> list[dict[str, Any]]:
    """What the person did (action and what kind of thing, not whom), and what was done to their
    account (with the details, not who did it)."""
    t = _tables()["audit_logs"]
    rows = (
        await db.execute(
            select(t)
            .where(
                or_(
                    t.c.actor_id == user_id,
                    (t.c.target_type == "user") & (t.c.target_id == str(user_id)),
                )
            )
            .order_by(t.c.created_at)
        )
    ).all()
    out: list[dict[str, Any]] = []
    for r in rows:
        mine = r.actor_id == user_id
        about_me = r.target_type == "user" and r.target_id == str(user_id)
        item: dict[str, Any] = {
            "action": r.action,
            "target_type": r.target_type,
            "created_at": _json(r.created_at),
            "by_you": mine,
        }
        if about_me:
            item["details"] = r.details
        out.append(item)
    return out


def withheld() -> dict[str, str]:
    return dict(WITHHELD)

"""Signed links in non-security email (D-143): one-click unsubscribe (RFC 8058) and the
preference centre. A link names an account and a scope (one category, "digest" for the daily
digest, or "all") and is signed with the server key, so it needs no table and no sign-in, and
only changes email preferences: it can never sign anyone in or read anything else."""

import uuid
from urllib.parse import quote

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import sign, signature_matches
from app.modules.users.settings import CATEGORIES

SCOPES: frozenset[str] = frozenset({*CATEGORIES, "digest", "all"})
INVALID = AppError("TOKEN_INVALID", "This link isn’t valid. Open your email settings instead.", 400)


def _value(user_id: uuid.UUID, scope: str) -> str:
    return f"email-prefs:{user_id}:{scope}"


def token(settings: Settings, user_id: uuid.UUID, scope: str) -> str:
    if scope not in SCOPES:
        raise ValueError(f"unknown email scope {scope!r}")
    return f"{user_id.hex}.{scope}.{sign(settings.secret_key, _value(user_id, scope))}"


def parse(settings: Settings, value: str) -> tuple[uuid.UUID, str]:
    """The account and scope of a link's token, or TOKEN_INVALID."""
    parts = value.split(".") if value and len(value) <= 200 else []
    if len(parts) != 3 or parts[1] not in SCOPES:
        raise INVALID
    try:
        user_id = uuid.UUID(hex=parts[0])
    except ValueError:
        raise INVALID from None
    if not signature_matches(settings.secret_key, _value(user_id, parts[1]), parts[2]):
        raise INVALID
    return user_id, parts[1]


def unsubscribe_url(settings: Settings, user_id: uuid.UUID, scope: str) -> str:
    """The List-Unsubscribe target: a POST here (no body needed) unsubscribes at once."""
    t = quote(token(settings, user_id, scope))
    return f"{settings.public_api_url.rstrip('/')}/api/v1/email/unsubscribe?token={t}"


def preferences_url(settings: Settings, user_id: uuid.UUID, scope: str) -> str:
    """The preference centre on the web, opened from an email's footer."""
    t = quote(token(settings, user_id, scope))
    return f"{settings.public_web_url.rstrip('/')}/email/preferences?token={t}"


def headers(settings: Settings, user_id: uuid.UUID, scope: str) -> dict[str, str]:
    """List-Unsubscribe and List-Unsubscribe-Post (RFC 8058): mail apps show their own
    Unsubscribe button and POST to the URL; Gmail and Yahoo require both for bulk senders."""
    return {
        "List-Unsubscribe": f"<{unsubscribe_url(settings, user_id, scope)}>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    }

"""Google sign-in: OAuth 2.0 authorization code with PKCE, OpenID Connect ID token.

The ID token comes straight from Google's token endpoint over TLS, which OpenID Connect Core
(3.1.3.7) accepts in place of checking its signature; its issuer, audience, expiry and nonce are
still checked. The browser is bound to the flow by a short-lived cookie holding the state.
"""

import base64
import hashlib
import json
import logging
import secrets
import time
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlencode

from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from app.core import rate_limit
from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import AppSettings, DbSession, HttpClient, RedisClient, client_ip
from app.core.errors import AppError
from app.core.rate_limit import Limit
from app.modules.auth import devices, sessions
from app.modules.auth.deps import DeviceViewer
from app.modules.profiles.models import Profile
from app.modules.users.models import OAuthAccount, User

router = APIRouter(prefix=f"{API_PREFIX}/auth/google", tags=["auth"])
logger = logging.getLogger("afterglow.auth")

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 (a URL, not a password)
ISSUERS = {"accounts.google.com", "https://accounts.google.com"}
STATE_COOKIE = "ag_oauth"
STATE_TTL = 600
START_IP = Limit("google_start_ip", 20, 60)


def _callback_url(settings: Settings) -> str:
    return f"{settings.public_api_url.rstrip('/')}{API_PREFIX}/auth/google/callback"


def safe_next(value: str | None) -> str:
    """Only paths on our own site: never an open redirect."""
    if not value or not value.startswith("/") or value.startswith("//") or "\\" in value:
        return "/home"
    return value[:500]


def _web(settings: Settings, path: str) -> str:
    return f"{settings.public_web_url.rstrip('/')}{path}"


def _require_configured(settings: Settings) -> None:
    if not settings.google_enabled:
        raise AppError("GOOGLE_NOT_CONFIGURED", "Google sign-in is not available here.", 503)


@router.get("/start")
async def start(
    request: Request, redis: RedisClient, settings: AppSettings, next: str | None = None
) -> RedirectResponse:
    _require_configured(settings)
    await rate_limit.enforce(redis, START_IP, client_ip(request))
    state = secrets.token_urlsafe(24)
    nonce = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )
    await redis.set(
        f"oauth:google:{state}",
        json.dumps({"nonce": nonce, "verifier": verifier, "next": safe_next(next)}),
        ex=STATE_TTL,
    )
    query = urlencode(
        {
            "client_id": settings.google_client_id,
            "redirect_uri": _callback_url(settings),
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
    )
    response = RedirectResponse(f"{AUTHORIZE_URL}?{query}", status_code=302)
    response.set_cookie(
        STATE_COOKIE,
        state,
        max_age=STATE_TTL,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path=f"{API_PREFIX}/auth/google",
    )
    return response


def _claims(id_token: str) -> dict[str, Any]:
    try:
        payload = id_token.split(".")[1]
        decoded: dict[str, Any] = json.loads(
            base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        )
    except (IndexError, ValueError) as exc:
        raise ValueError("malformed id_token") from exc
    return decoded


def check_claims(claims: dict[str, Any], settings: Settings, nonce: str) -> None:
    if claims.get("iss") not in ISSUERS:
        raise ValueError("wrong issuer")
    if claims.get("aud") != settings.google_client_id:
        raise ValueError("wrong audience")
    if float(claims.get("exp", 0)) < time.time():
        raise ValueError("expired")
    if claims.get("nonce") != nonce:
        raise ValueError("nonce mismatch")
    if not claims.get("sub") or not claims.get("email"):
        raise ValueError("missing subject or email")
    if claims.get("email_verified") is not True:
        raise ValueError("email not verified by Google")


async def _account_for(db: DbSession, claims: dict[str, Any]) -> User:
    subject = str(claims["sub"])
    email = str(claims["email"]).strip().lower()
    linked = (
        await db.scalars(
            select(OAuthAccount).where(
                OAuthAccount.provider == "google", OAuthAccount.subject == subject
            )
        )
    ).first()
    if linked is not None:
        user = await db.get(User, linked.user_id)
        if user is not None:
            return user
    user = (await db.scalars(select(User).where(User.email == email))).first()
    if user is None:
        name = (str(claims.get("name") or email.split("@")[0]).strip() or "Viewer")[:40]
        user = User(email=email, display_name=name)
        db.add(user)
        await db.flush()
        db.add(Profile(user_id=user.id, name=name[:20]))
    # Google vouches for the address, so linking marks it verified.
    if user.email_verified_at is None:
        user.email_verified_at = datetime.now(UTC)
    db.add(OAuthAccount(user_id=user.id, provider="google", subject=subject))
    await db.flush()
    return user


@router.get("/callback")
async def callback(
    request: Request,
    v: DeviceViewer,
    db: DbSession,
    redis: RedisClient,
    http: HttpClient,
    settings: AppSettings,
    state: str | None = None,
    code: str | None = None,
    error: str | None = None,
) -> Response:
    _require_configured(settings)
    failed = RedirectResponse(_web(settings, "/login?error=google"), status_code=302)
    failed.delete_cookie(STATE_COOKIE, path=f"{API_PREFIX}/auth/google")
    cookie_state = request.cookies.get(STATE_COOKIE)
    if error or not state or not code or cookie_state != state:
        return failed
    stored = await redis.getdel(f"oauth:google:{state}")
    if not stored:
        return failed
    flow = json.loads(stored)
    try:
        exchanged = await http.post(
            TOKEN_URL,
            data={
                "code": code,
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "redirect_uri": _callback_url(settings),
                "grant_type": "authorization_code",
                "code_verifier": flow["verifier"],
            },
            timeout=10.0,
        )
        exchanged.raise_for_status()
        claims = _claims(str(exchanged.json()["id_token"]))
        check_claims(claims, settings, flow["nonce"])
    except (ValueError, KeyError, TypeError) as exc:
        logger.warning("google_sign_in_rejected", extra={"reason": str(exc)})
        return failed
    except Exception as exc:  # network or HTTP error from Google
        logger.warning("google_sign_in_failed", extra={"reason": type(exc).__name__})
        return failed
    user = await _account_for(db, claims)
    if user.suspended_at is not None:
        await db.commit()
        refused = RedirectResponse(_web(settings, "/login?error=suspended"), status_code=302)
        refused.delete_cookie(STATE_COOKIE, path=f"{API_PREFIX}/auth/google")
        return refused
    if user.delete_after is not None:
        # Set for deletion: signing in does not undo it (the emailed link does).
        await db.commit()
        pending = RedirectResponse(_web(settings, "/login?error=deletion_pending"), status_code=302)
        pending.delete_cookie(STATE_COOKIE, path=f"{API_PREFIX}/auth/google")
        return pending
    done = RedirectResponse(_web(settings, flow["next"]), status_code=302)
    await sessions.start(
        db, done, settings, user, request.headers.get("user-agent", ""), replace=v.session
    )
    await db.commit()
    await devices.recognise(request, done, db, settings, user)
    done.delete_cookie(STATE_COOKIE, path=f"{API_PREFIX}/auth/google")
    return done

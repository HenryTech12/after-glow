"""Human checks behind one interface: Cloudflare Turnstile (D-066).

Asked for after repeated failed sign-ins. Turnstile answers are single-use and expire after five
minutes; Cloudflare verifies them server-side (siteverify). Without TURNSTILE_SECRET_KEY, which
only development and tests allow, any non-empty answer passes, so the flow can be exercised
locally without a Cloudflare account.
"""

import logging
from typing import Protocol

import httpx

from app.core.config import Settings

logger = logging.getLogger("afterglow.captcha")

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


class Captcha(Protocol):
    async def verify(self, answer: str, remote_ip: str) -> bool: ...


class Turnstile:
    def __init__(self, secret: str, http: httpx.AsyncClient) -> None:
        self._secret = secret
        self._http = http

    async def verify(self, answer: str, remote_ip: str) -> bool:
        if not answer or len(answer) > 2048:
            return False
        try:
            response = await self._http.post(
                SITEVERIFY_URL,
                data={"secret": self._secret, "response": answer, "remoteip": remote_ip},
                timeout=5.0,
            )
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError):
            # Fail closed: without Cloudflare's word the challenge is not passed. The caller can
            # retry; nobody is locked out.
            logger.warning("turnstile_unavailable")
            return False
        if not result.get("success"):
            logger.info("turnstile_failed", extra={"codes": result.get("error-codes", [])})
        return bool(result.get("success"))


class DevelopmentCaptcha:
    """Development and tests only (refused in staging and production by Settings)."""

    async def verify(self, answer: str, remote_ip: str) -> bool:
        return bool(answer)


def captcha_from_settings(settings: Settings, http: httpx.AsyncClient) -> Captcha:
    if settings.turnstile_secret_key:
        return Turnstile(settings.turnstile_secret_key, http)
    return DevelopmentCaptcha()

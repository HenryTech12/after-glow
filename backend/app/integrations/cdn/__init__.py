"""Playback tokens for the media edge (D-075).

The API never serves video. It signs a short-lived token that the media edge (a Cloudflare
Worker in front of R2; a Node server in front of MinIO locally) checks on every request. The
token sits in the URL path, so every relative URL in the HLS playlists inherits it:

    {MEDIA_PUBLIC_URL}/m/{token}/titles/{title}/{asset}/master.m3u8

token = b64url(payload) "." b64url(HMAC-SHA256(secret, b64url(payload))), payload
{"v":1,"k":kid,"p":"titles/<title>/<asset>","s":<playback session id>,"e":<unix expiry>}.
The format is fixed by infra/media-edge/edge.mjs; infra/media-edge/test-vector.json is checked
by both sides' tests.
"""

import base64
import hashlib
import hmac
import json
import re
from dataclasses import dataclass

KID = re.compile(r"^[a-z0-9]{1,8}$")
PREFIX = re.compile(r"^titles/[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,64}$")


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def parse_keys(text: str) -> list[tuple[str, str]]:
    """ "kid:secret,kid2:secret2" -> [(kid, secret), ...]; the first signs, the rest still
    verify at the edge (rotation)."""
    keys: list[tuple[str, str]] = []
    for item in text.split(","):
        kid, sep, secret = item.strip().partition(":")
        if not sep:
            continue
        if not KID.match(kid) or len(secret.strip()) < 16:
            raise ValueError(
                "MEDIA_TOKEN_KEYS entries are kid:secret, kid a-z0-9 (1-8), secret 16+"
            )
        keys.append((kid, secret.strip()))
    return keys


@dataclass(frozen=True)
class Grant:
    token: str
    expires_at: int  # unix seconds
    base_url: str  # {MEDIA_PUBLIC_URL}/m/{token}/{prefix}

    def url(self, file: str) -> str:
        return f"{self.base_url}/{file}"


def sign(
    kid: str,
    secret: str,
    prefix: str,
    session_id: str,
    expires_at: int,
    max_height: int | None = None,
) -> str:
    """`max_height` caps the rungs the edge serves for this token (D-110); None: uncapped."""
    if not PREFIX.match(prefix):
        raise ValueError(f"not a media prefix: {prefix!r}")
    claims: dict[str, object] = {"v": 1, "k": kid, "p": prefix, "s": session_id, "e": expires_at}
    if max_height is not None:
        if not 144 <= max_height <= 4320:
            raise ValueError("max_height out of range")
        claims["h"] = max_height
    payload = json.dumps(claims, separators=(",", ":")).encode()
    body = _b64(payload)
    signature = hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest()
    return f"{body}.{_b64(signature)}"


def grant(
    public_url: str,
    keys: list[tuple[str, str]],
    prefix: str,
    session_id: str,
    expires_at: int,
    max_height: int | None = None,
) -> Grant:
    kid, secret = keys[0]
    token = sign(kid, secret, prefix, session_id, expires_at, max_height)
    return Grant(
        token=token,
        expires_at=expires_at,
        base_url=f"{public_url.rstrip('/')}/m/{token}/{prefix}",
    )

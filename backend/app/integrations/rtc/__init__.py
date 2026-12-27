"""Calls in watch parties (D-081): an SFU behind one interface. LiveKit is the implementation,
self-hosted (its Docker image locally) or LiveKit Cloud; both speak the same API.

The film never goes through the call: every member streams it from the CDN. The call carries
only microphones and cameras (no screen sharing, no recording: tokens never grant either,
and nothing here starts an egress).

Server-side controls go through LiveKit's RoomService (Twirp over HTTPS, JSON), signed with a
short-lived admin token; access tokens are HS256 JWTs. Both are signed here with the standard
library, so the integration needs no SDK.
"""

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from app.core.config import Settings

ADMIN_TOKEN_SECONDS = 60


class CallUnavailable(Exception):
    """The SFU could not be reached or refused the request."""


@dataclass(frozen=True)
class Grant:
    room: str
    identity: str
    name: str
    camera: bool
    seconds: int


class CallProvider(Protocol):
    url: str

    def token(self, grant: Grant) -> str: ...

    async def mute(self, room: str, identity: str, kind: str) -> int: ...

    async def mute_all(self, room: str, except_identity: str) -> int: ...

    async def set_camera(self, room: str, identity: str, allowed: bool) -> None: ...

    async def remove(self, room: str, identity: str) -> None: ...

    async def close(self, room: str) -> None: ...


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def sign_jwt(secret: str, claims: dict[str, Any]) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = _b64(json.dumps(claims, separators=(",", ":")).encode())
    mac = hmac.new(secret.encode(), f"{header}.{body}".encode(), hashlib.sha256).digest()
    return f"{header}.{body}.{_b64(mac)}"


def read_jwt(secret: str, token: str) -> dict[str, Any]:
    """The claims of a token signed with `secret` (tests and the dev check); raises
    ValueError when the signature does not match."""
    header, body, mac = token.split(".")
    want = hmac.new(secret.encode(), f"{header}.{body}".encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(_b64(want), mac):
        raise ValueError("bad signature")
    padded = body + "=" * (-len(body) % 4)
    claims: dict[str, Any] = json.loads(base64.urlsafe_b64decode(padded))
    return claims


def sources(camera: bool) -> list[str]:
    return ["microphone", "camera"] if camera else ["microphone"]


class LiveKit:
    def __init__(self, settings: Settings, client: httpx.AsyncClient) -> None:
        self.url = settings.livekit_url
        self.api_url = settings.livekit_api_url.rstrip("/")
        self.key = settings.livekit_api_key
        self.secret = settings.livekit_api_secret
        self.client = client

    def token(self, grant: Grant) -> str:
        now = int(time.time())
        return sign_jwt(
            self.secret,
            {
                "iss": self.key,
                "sub": grant.identity,
                "name": grant.name,
                "nbf": now - 10,
                "exp": now + grant.seconds,
                "video": {
                    "room": grant.room,
                    "roomJoin": True,
                    "canSubscribe": True,
                    "canPublish": True,
                    # Party chat goes through our own gateway, filtered and moderated.
                    "canPublishData": False,
                    "canPublishSources": sources(grant.camera),
                    "canUpdateOwnMetadata": False,
                },
            },
        )

    def _admin(self, room: str) -> str:
        now = int(time.time())
        return sign_jwt(
            self.secret,
            {
                "iss": self.key,
                "sub": "afterglow-api",
                "nbf": now - 10,
                "exp": now + ADMIN_TOKEN_SECONDS,
                "video": {"room": room, "roomAdmin": True, "roomCreate": True},
            },
        )

    async def _call(self, method: str, room: str, body: dict[str, Any]) -> dict[str, Any]:
        try:
            response = await self.client.post(
                f"{self.api_url}/twirp/livekit.RoomService/{method}",
                json=body,
                headers={"Authorization": f"Bearer {self._admin(room)}"},
                timeout=httpx.Timeout(5.0, connect=3.0),
            )
        except httpx.HTTPError as exc:
            raise CallUnavailable(str(exc)) from exc
        if response.status_code == 404 or (
            response.status_code >= 400 and "not_found" in response.text
        ):
            # The room or participant is already gone: nothing left to do.
            return {}
        if response.status_code >= 400:
            raise CallUnavailable(f"{method}: HTTP {response.status_code}")
        data: dict[str, Any] = response.json() if response.content else {}
        return data

    async def _participants(self, room: str) -> list[dict[str, Any]]:
        data = await self._call("ListParticipants", room, {"room": room})
        found: list[dict[str, Any]] = data.get("participants") or []
        return found

    @staticmethod
    def _is(track: dict[str, Any], kind: str) -> bool:
        value = str(track.get("type", "")).upper()
        source = str(track.get("source", "")).upper()
        if kind == "audio":
            return value in ("AUDIO", "0") or source == "MICROPHONE"
        return value in ("VIDEO", "1") and source != "SCREEN_SHARE"

    async def mute(self, room: str, identity: str, kind: str) -> int:
        muted = 0
        for person in await self._participants(room):
            if person.get("identity") != identity:
                continue
            for track in person.get("tracks") or []:
                if self._is(track, kind) and not track.get("muted"):
                    await self._call(
                        "MutePublishedTrack",
                        room,
                        {
                            "room": room,
                            "identity": identity,
                            "track_sid": track["sid"],
                            "muted": True,
                        },
                    )
                    muted += 1
        return muted

    async def mute_all(self, room: str, except_identity: str) -> int:
        muted = 0
        for person in await self._participants(room):
            identity = person.get("identity")
            if not isinstance(identity, str) or identity == except_identity:
                continue
            for track in person.get("tracks") or []:
                if self._is(track, "audio") and not track.get("muted"):
                    await self._call(
                        "MutePublishedTrack",
                        room,
                        {
                            "room": room,
                            "identity": identity,
                            "track_sid": track["sid"],
                            "muted": True,
                        },
                    )
                    muted += 1
        return muted

    async def set_camera(self, room: str, identity: str, allowed: bool) -> None:
        await self._call(
            "UpdateParticipant",
            room,
            {
                "room": room,
                "identity": identity,
                "permission": {
                    "can_subscribe": True,
                    "can_publish": True,
                    "can_publish_data": False,
                    "can_publish_sources": [s.upper() for s in sources(allowed)],
                },
            },
        )

    async def remove(self, room: str, identity: str) -> None:
        await self._call("RemoveParticipant", room, {"room": room, "identity": identity})

    async def close(self, room: str) -> None:
        await self._call("DeleteRoom", room, {"room": room})


def provider_from_settings(settings: Settings, client: httpx.AsyncClient) -> CallProvider | None:
    """None when calls are switched off (LIVEKIT_URL empty)."""
    if not settings.livekit_url:
        return None
    return LiveKit(settings, client)

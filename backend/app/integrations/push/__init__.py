"""Web push (D-145), sent straight to the browser's push service: free, no third party between
us and the browser.

- Message encryption: RFC 8291 (aes128gcm, RFC 8188), so the push service can't read it.
- Sender identity: VAPID (RFC 8292), an ES256 token signed with our private key.

Providers run in Celery workers, never in a request. `RecordingSender` keeps what it would
have sent, for tests and for development without push keys.
"""

import base64
import json
import os
import struct
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal, Protocol
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

if TYPE_CHECKING:
    from app.core.config import Settings

Urgency = Literal["very-low", "low", "normal", "high"]
RECORD_SIZE = 4096
# A push service may refuse more than 4096 bytes of body; header (86) + tag (16) + delimiter.
MAX_PAYLOAD = RECORD_SIZE - 86 - 16 - 1


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64url(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _public_bytes(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def _hkdf(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def generate_vapid_keys() -> tuple[str, str]:
    """(public, private), base64url: the public key is an uncompressed P-256 point (what the
    browser's PushManager.subscribe takes as applicationServerKey), the private key its 32-byte
    scalar."""
    private = ec.generate_private_key(ec.SECP256R1())
    raw = private.private_numbers().private_value.to_bytes(32, "big")
    return b64url(_public_bytes(private.public_key())), b64url(raw)


def encrypt(
    payload: bytes,
    p256dh: str,
    auth_secret: str,
    *,
    salt: bytes | None = None,
    server_key: ec.EllipticCurvePrivateKey | None = None,
) -> bytes:
    """The request body for one push message (RFC 8291 section 3.4): a single aes128gcm
    record. `salt` and `server_key` are for tests; normally both are fresh each time."""
    if len(payload) > MAX_PAYLOAD:
        raise ValueError("push payload too large")
    ua_public = unb64url(p256dh)
    auth = unb64url(auth_secret)
    if len(ua_public) != 65 or len(auth) != 16:
        raise ValueError("bad subscription keys")
    receiver = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    sender = server_key or ec.generate_private_key(ec.SECP256R1())
    as_public = _public_bytes(sender.public_key())
    shared = sender.exchange(ec.ECDH(), receiver)
    ikm = _hkdf(auth, shared, b"WebPush: info\x00" + ua_public + as_public, 32)
    salt = salt or os.urandom(16)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    # One record, so the last-record delimiter (0x02) and no padding.
    sealed = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    header = salt + struct.pack("!IB", RECORD_SIZE, len(as_public)) + as_public
    return header + sealed


def vapid_authorization(
    endpoint: str, private_key: str, public_key: str, subject: str, now: float | None = None
) -> str:
    """`Authorization: vapid t=<JWT>, k=<public key>` for this push service (RFC 8292)."""
    parts = urlsplit(endpoint)
    claims = {
        "aud": f"{parts.scheme}://{parts.netloc}",
        "exp": int((now or time.time()) + 12 * 60 * 60),
        "sub": subject,
    }
    head = b64url(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    body = b64url(json.dumps(claims, separators=(",", ":")).encode())
    signing_input = f"{head}.{body}".encode()
    key = ec.derive_private_key(int.from_bytes(unb64url(private_key), "big"), ec.SECP256R1())
    r, s = decode_dss_signature(key.sign(signing_input, ec.ECDSA(hashes.SHA256())))
    signature = b64url(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    return f"vapid t={head}.{body}.{signature}, k={public_key}"


@dataclass(frozen=True)
class PushMessage:
    endpoint: str
    p256dh: str
    auth_secret: str
    payload: dict[str, str]
    # How long the push service keeps it for an offline browser (seconds).
    ttl: int = 24 * 60 * 60
    urgency: Urgency = "normal"
    # A newer message with the same topic replaces an undelivered older one.
    topic: str | None = None


class PushGone(Exception):
    """The subscription no longer exists (404 or 410): forget it."""


class PushUnavailable(Exception):
    """A temporary failure (network, 429, 5xx): try again later."""


class PushRejected(Exception):
    """The push service refused this message (other 4xx)."""


class PushSender(Protocol):
    def send(self, message: PushMessage) -> None: ...


class WebPushSender:
    def __init__(
        self,
        public_key: str,
        private_key: str,
        subject: str,
        client: httpx.Client | None = None,
    ) -> None:
        self._public = public_key
        self._private = private_key
        self._subject = subject
        self._client = client or httpx.Client(timeout=httpx.Timeout(10.0, connect=5.0))

    def send(self, message: PushMessage) -> None:
        body = encrypt(
            json.dumps(message.payload, separators=(",", ":")).encode(),
            message.p256dh,
            message.auth_secret,
        )
        headers = {
            "Authorization": vapid_authorization(
                message.endpoint, self._private, self._public, self._subject
            ),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(message.ttl),
            "Urgency": message.urgency,
        }
        if message.topic:
            headers["Topic"] = message.topic[:32]
        try:
            response = self._client.post(message.endpoint, content=body, headers=headers)
        except httpx.HTTPError as exc:
            raise PushUnavailable(type(exc).__name__) from exc
        if response.status_code in (200, 201, 202, 204):
            return
        if response.status_code in (404, 410):
            raise PushGone(str(response.status_code))
        if response.status_code == 429 or response.status_code >= 500:
            raise PushUnavailable(str(response.status_code))
        raise PushRejected(f"{response.status_code}: {response.text[:200]}")


@dataclass
class RecordingSender:
    """Keeps every message instead of sending it (tests; development without VAPID keys)."""

    sent: list[PushMessage] = field(default_factory=list)
    gone: set[str] = field(default_factory=set)

    def send(self, message: PushMessage) -> None:
        if message.endpoint in self.gone:
            raise PushGone("410")
        self.sent.append(message)


def sender_from_settings(settings: "Settings") -> PushSender | None:
    """The real sender when VAPID keys are set; None (push is off) otherwise."""
    if not (settings.vapid_public_key and settings.vapid_private_key):
        return None
    return WebPushSender(
        settings.vapid_public_key, settings.vapid_private_key, settings.vapid_subject
    )

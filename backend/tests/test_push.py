"""Web push (D-145): RFC 8291 encryption, VAPID, subscriptions (allow and deny), delivery
rules (quiet hours, Data Saver, gone browsers)."""

import base64
import json
import struct
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import text

from app.integrations.push import (
    MAX_PAYLOAD,
    PushGone,
    PushMessage,
    PushRejected,
    PushUnavailable,
    RecordingSender,
    WebPushSender,
    b64url,
    encrypt,
    generate_vapid_keys,
    unb64url,
    vapid_authorization,
)
from app.modules.notifications import push
from app.modules.notifications.service import Notice, send
from tests.conftest import Stack, make_settings, sql

PUBLIC, PRIVATE = generate_vapid_keys()
ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123def456"


def _hkdf(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


class Browser:
    """The receiving side of RFC 8291, as a browser does it."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = b"0123456789abcdef"

    @property
    def p256dh(self) -> str:
        raw = self.key.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
        )
        return b64url(raw)

    @property
    def auth_secret(self) -> str:
        return b64url(self.auth)

    def decrypt(self, body: bytes) -> bytes:
        salt, rs, idlen = body[:16], struct.unpack("!I", body[16:20])[0], body[20]
        assert rs == 4096 and idlen == 65
        as_public = body[21 : 21 + idlen]
        sealed = body[21 + idlen :]
        sender = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_public)
        shared = self.key.exchange(ec.ECDH(), sender)
        ua_public = unb64url(self.p256dh)
        ikm = _hkdf(self.auth, shared, b"WebPush: info\x00" + ua_public + as_public, 32)
        cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
        nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
        plain = AESGCM(cek).decrypt(nonce, sealed, None)
        assert plain.endswith(b"\x02")
        return plain[:-1]


def test_encryption_round_trips_and_differs_each_time() -> None:
    browser = Browser()
    message = json.dumps({"title": "Party is live", "href": "/parties/p1"}).encode()
    first = encrypt(message, browser.p256dh, browser.auth_secret)
    second = encrypt(message, browser.p256dh, browser.auth_secret)
    assert browser.decrypt(first) == message
    assert browser.decrypt(second) == message
    assert first != second  # fresh salt and server key each time


def test_encryption_rejects_bad_keys_and_oversized_payloads() -> None:
    browser = Browser()
    with pytest.raises(ValueError, match="bad subscription keys"):
        encrypt(b"x", b64url(b"short"), browser.auth_secret)
    with pytest.raises(ValueError, match="too large"):
        encrypt(b"x" * (MAX_PAYLOAD + 1), browser.p256dh, browser.auth_secret)


def test_vapid_token_is_signed_for_the_push_service_origin() -> None:
    header = vapid_authorization(ENDPOINT, PRIVATE, PUBLIC, "mailto:ops@example.com", now=1000)
    assert header.startswith("vapid t=") and header.endswith(f", k={PUBLIC}")
    jwt = header.removeprefix("vapid t=").split(",")[0]
    head, body, sig = jwt.split(".")
    claims = json.loads(base64.urlsafe_b64decode(body + "=="))
    assert claims == {
        "aud": "https://fcm.googleapis.com",
        "exp": 1000 + 12 * 3600,
        "sub": "mailto:ops@example.com",
    }
    raw = unb64url(sig)
    public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64url(PUBLIC))
    signature = encode_dss_signature(
        int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")
    )
    public.verify(signature, f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))


def test_sender_maps_push_service_answers() -> None:
    browser = Browser()
    seen: list[httpx.Request] = []

    def answer(status: int) -> WebPushSender:
        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(status)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        return WebPushSender(PUBLIC, PRIVATE, "mailto:ops@example.com", client)

    message = PushMessage(ENDPOINT, browser.p256dh, browser.auth_secret, {"title": "Hi"}, topic="t")
    answer(201).send(message)
    request = seen[-1]
    assert request.headers["content-encoding"] == "aes128gcm"
    assert request.headers["ttl"] == "86400" and request.headers["topic"] == "t"
    assert json.loads(browser.decrypt(request.content)) == {"title": "Hi"}
    with pytest.raises(PushGone):
        answer(410).send(message)
    with pytest.raises(PushGone):
        answer(404).send(message)
    with pytest.raises(PushUnavailable):
        answer(503).send(message)
    with pytest.raises(PushUnavailable):
        answer(429).send(message)
    with pytest.raises(PushRejected):
        answer(400).send(message)


@pytest.fixture
def settings() -> Any:
    return make_settings(vapid_public_key=PUBLIC, vapid_private_key=PRIVATE)


def subscription(endpoint: str = ENDPOINT, data_saver_ok: bool = False) -> dict[str, Any]:
    browser = Browser()
    return {
        "endpoint": endpoint,
        "keys": {"p256dh": browser.p256dh, "auth": browser.auth_secret},
        "data_saver_ok": data_saver_ok,
    }


async def test_config_and_subscriptions(stack: Stack) -> None:
    config = (await (await stack.browser()).get("/api/v1/push/config")).json()
    assert config == {"enabled": True, "public_key": PUBLIC}
    ada = await stack.signup()
    r = await ada.post("/api/v1/push/subscriptions", json=subscription())
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 1 and items[0]["this_browser"] and items[0]["label"]
    # Subscribing again updates the same browser.
    r = await ada.post("/api/v1/push/subscriptions", json=subscription(data_saver_ok=True))
    assert [i["data_saver_ok"] for i in r.json()["items"]] == [True]
    listed = await ada.get("/api/v1/push/subscriptions", params={"endpoint": ENDPOINT})
    assert listed.json()["items"][0]["this_browser"]
    r = await ada.request("DELETE", "/api/v1/push/subscriptions", json={"endpoint": ENDPOINT})
    assert r.json()["items"] == []


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://fcm.googleapis.com/fcm/send/abc123def456",  # not HTTPS
        "https://169.254.169.254/latest/meta-data/xx",  # metadata service (SSRF)
        "https://evil.example.com/fcm.googleapis.com/x",
        "https://fcm.googleapis.com.evil.example/abc123",
        "https://fcm.googleapis.com:8443/fcm/send/abc123",
        "https://user@fcm.googleapis.com/fcm/send/abc123",
    ],
)
async def test_only_browser_push_services_are_accepted(stack: Stack, endpoint: str) -> None:
    ada = await stack.signup()
    r = await ada.post("/api/v1/push/subscriptions", json=subscription(endpoint))
    assert r.status_code == 422 and r.json()["error"]["code"] == "PUSH_ENDPOINT_INVALID"


async def test_subscribing_needs_an_account_and_push_switched_on(stack: Stack) -> None:
    guest = await stack.browser()
    r = await guest.post("/api/v1/push/subscriptions", json=subscription())
    assert r.status_code in (401, 403)
    stack.app.state.settings.vapid_private_key = None
    try:
        ada = await stack.signup()
        r = await ada.post("/api/v1/push/subscriptions", json=subscription())
        assert r.status_code == 409 and r.json()["error"]["code"] == "PUSH_UNAVAILABLE"
    finally:
        stack.app.state.settings.vapid_private_key = PRIVATE


async def test_a_browser_belongs_to_one_account(stack: Stack) -> None:
    ada = await stack.signup()
    bo = await stack.signup("bo@example.com", "Bo")
    await ada.post("/api/v1/push/subscriptions", json=subscription())
    await bo.post("/api/v1/push/subscriptions", json=subscription())
    assert (await ada.get("/api/v1/push/subscriptions")).json()["items"] == []
    assert len((await bo.get("/api/v1/push/subscriptions")).json()["items"]) == 1
    # Bo can't remove a browser that isn't his by id.
    bo_id = (await bo.get("/api/v1/push/subscriptions")).json()["items"][0]["id"]
    await ada.request("DELETE", f"/api/v1/push/subscriptions/{bo_id}")
    assert len((await bo.get("/api/v1/push/subscriptions")).json()["items"]) == 1


async def user_id(email: str) -> Any:
    from sqlalchemy.ext.asyncio import create_async_engine

    from tests.conftest import TEST_DATABASE_URL

    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        found = (
            await conn.execute(text("SELECT id FROM users WHERE email = :e"), {"e": email})
        ).one()
    await engine.dispose()
    return found[0]


async def test_notices_become_pushes_only_with_a_subscription_and_outside_quiet_hours(
    stack: Stack,
) -> None:
    ada = await stack.signup()
    uid = await user_id("ada@example.com")
    r = await ada.put(
        "/api/v1/me/settings",
        json={"notifications": {"party_invites": {"in_app": True, "email": False, "push": True}}},
    )
    assert r.status_code == 200, r.text
    sm = stack.app.state.db.sessionmaker
    notice = Notice(uid, "party_invite", "party_invite:p1", "Bo invited you", "Film", "/parties")
    async with sm() as db:
        await send(db, stack.app.state.settings, stack.app.state.email_enqueue, [notice])
    assert not [p for p, q in stack.outbox if q == "notifications"]  # no browser subscribed
    await ada.post("/api/v1/push/subscriptions", json=subscription())
    second = Notice(uid, "party_invite", "party_invite:p2", "Bo invited you", "Film", "/parties")
    async with sm() as db:
        await send(db, stack.app.state.settings, stack.app.state.email_enqueue, [second])
    pushed = [p for p, q in stack.outbox if q == "notifications"]
    assert len(pushed) == 1
    assert pushed[0]["message"] == {
        "title": "Bo invited you",
        "body": "Film",
        "href": "/parties",
        "tag": "party_invite:p2",
    }
    assert pushed[0]["urgency"] == "high"
    # Quiet hours all day: nothing is pushed.
    await ada.put(
        "/api/v1/me/settings",
        json={
            "quiet_hours": {"enabled": True, "start": "00:00", "end": "23:59", "timezone": "UTC"}
        },
    )
    third = Notice(uid, "party_invite", "party_invite:p3", "Bo invited you", "Film", "/parties")
    async with sm() as db:
        await send(
            db,
            stack.app.state.settings,
            stack.app.state.email_enqueue,
            [third],
            now=datetime(2027, 1, 5, 12, 0, tzinfo=UTC),
        )
    assert len([p for p, q in stack.outbox if q == "notifications"]) == 1


async def test_delivery_skips_data_saver_and_forgets_gone_browsers(stack: Stack) -> None:
    ada = await stack.signup()
    uid = await user_id("ada@example.com")
    await ada.post("/api/v1/push/subscriptions", json=subscription())
    other = "https://updates.push.services.mozilla.com/wpush/v2/zzz999"
    await ada.post("/api/v1/push/subscriptions", json=subscription(other, data_saver_ok=True))
    sm = stack.app.state.db.sessionmaker
    payload = push.payload_for(Notice(uid, "reply", "reply:1", "Bo replied", "Nice", "/title/x"))
    sender = RecordingSender()
    assert (await push.deliver(payload, sender=sender, sessionmaker=sm))["sent"] == 2
    # Data Saver on the profile: only the browser that opted in still gets pushes.
    await sql("UPDATE profiles SET data_mode = 'saver' WHERE user_id = :u", u=uid)
    sender = RecordingSender()
    counts = await push.deliver(payload, sender=sender, sessionmaker=sm)
    assert counts["sent"] == 1 and counts["skipped"] == 1
    assert [m.endpoint for m in sender.sent] == [other]
    # The push service says the browser unsubscribed: it is forgotten.
    sender = RecordingSender(gone={other})
    assert (await push.deliver(payload, sender=sender, sessionmaker=sm))["gone"] == 1
    assert len((await ada.get("/api/v1/push/subscriptions")).json()["items"]) == 1

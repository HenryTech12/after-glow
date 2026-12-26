"""Unit tests for the security primitives: passwords, tokens, signatures, encryption, TOTP,
rate limits and device labels."""

import base64
import time

import pytest
from redis.asyncio import Redis

from app.core import rate_limit, totp
from app.core.config import DEV_DATA_ENCRYPTION_KEY
from app.core.errors import AppError
from app.core.rate_limit import Limit
from app.core.security import (
    decrypt,
    encrypt,
    hash_password,
    needs_rehash,
    new_token,
    sign,
    signature_matches,
    token_digest,
    verify_password,
)
from app.modules.auth.google import safe_next
from app.modules.auth.sessions import device_label
from tests.conftest import TEST_REDIS_URL


def test_password_hash_round_trip() -> None:
    hashed = hash_password("lagos2024nights")
    assert hashed.startswith("$argon2id$")
    assert verify_password("lagos2024nights", hashed)
    assert not verify_password("lagos2024night", hashed)
    assert not verify_password("anything", None)
    assert not verify_password("anything", "not-a-hash")
    assert not needs_rehash(hashed)


def test_tokens_are_random_and_stored_as_digests() -> None:
    a, b = new_token(), new_token()
    assert a != b
    assert len(a) >= 43
    assert len(token_digest(a)) == 32
    assert token_digest(a) != token_digest(b)


def test_signatures() -> None:
    sig = sign("key", "csrf:1")
    assert signature_matches("key", "csrf:1", sig)
    assert not signature_matches("key", "csrf:2", sig)
    assert not signature_matches("other", "csrf:1", sig)


def test_encryption_round_trip_and_tamper() -> None:
    sealed = encrypt(DEV_DATA_ENCRYPTION_KEY, "JBSWY3DPEHPK3PXP")
    assert "JBSWY3DP" not in sealed
    assert decrypt(DEV_DATA_ENCRYPTION_KEY, sealed) == "JBSWY3DPEHPK3PXP"
    assert encrypt(DEV_DATA_ENCRYPTION_KEY, "x") != encrypt(DEV_DATA_ENCRYPTION_KEY, "x")
    # Flip one bit of the decoded bytes: changing a base64 character could touch only the
    # unused padding bits of the last group, leaving the bytes as they were.
    raw = bytearray(base64.urlsafe_b64decode(sealed))
    for at in (0, len(raw) // 2, len(raw) - 1):  # nonce, ciphertext, tag
        bad = raw.copy()
        bad[at] ^= 0x01
        with pytest.raises(ValueError, match="integrity"):
            decrypt(DEV_DATA_ENCRYPTION_KEY, base64.urlsafe_b64encode(bytes(bad)).decode())


def test_totp_rfc6238_vector() -> None:
    # RFC 6238 appendix B, SHA-1 key "12345678901234567890" (base32), 6 digits.
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert totp.code_at(secret, 59) == "287082"
    assert totp.code_at(secret, 1111111109) == "081804"
    assert totp.code_at(secret, 2000000000) == "279037"


def test_totp_window_and_counter() -> None:
    secret = totp.new_secret()
    now = time.time()
    assert totp.counter_for(secret, totp.code_at(secret, now), now) == int(now // 30)
    assert totp.counter_for(secret, totp.code_at(secret, now - 30), now) == int(now // 30) - 1
    assert totp.counter_for(secret, totp.code_at(secret, now - 90), now) is None
    assert totp.counter_for(secret, "abc", now) is None
    uri = totp.provisioning_uri(secret, "ada@example.com", "Afterglow")
    assert uri.startswith("otpauth://totp/Afterglow:ada%40example.com?")
    assert f"secret={secret}" in uri


async def test_rate_limit_window() -> None:
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.flushdb()
    limit = Limit("unit", 2, 60)
    assert (await rate_limit.hit(redis, limit, "1.2.3.4"))[0]
    assert (await rate_limit.hit(redis, limit, "1.2.3.4"))[0]
    allowed, retry = await rate_limit.hit(redis, limit, "1.2.3.4")
    assert not allowed
    assert 0 < retry <= 60
    assert (await rate_limit.hit(redis, limit, "5.6.7.8"))[0]
    with pytest.raises(AppError) as err:
        await rate_limit.enforce(redis, limit, "1.2.3.4")
    assert err.value.status_code == 429
    # Keys hold a digest, not the subject.
    assert not [k async for k in redis.scan_iter("rl:unit:1.2.3.4")]
    await rate_limit.clear(redis, limit, "1.2.3.4")
    assert await rate_limit.count(redis, limit, "1.2.3.4") == 0
    await redis.aclose()


@pytest.mark.parametrize(
    ("ua", "label"),
    [
        (
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit Chrome/130 Mobile Safari/537",
            "Chrome on Android",
        ),
        (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604",
            "Safari on iOS",
        ),
        ("Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130", "Edge on Windows"),
        ("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Firefox/133.0", "Firefox on Linux"),
        ("", "Browser on this device"),
    ],
)
def test_device_label(ua: str, label: str) -> None:
    assert device_label(ua) == label


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("/parties?code=1", "/parties?code=1"),
        ("//evil", "/home"),
        ("https://x", "/home"),
        ("", "/home"),
    ],
)
def test_safe_next(value: str, expected: str) -> None:
    assert safe_next(value) == expected

"""Passwords, opaque tokens, signed values and encryption at rest.

- Passwords: Argon2id (argon2-cffi defaults, RFC 9106 low-memory profile).
- Session and email tokens: 32 random bytes, sent to the client once and stored only as a
  SHA-256 digest, so a database leak does not leak usable tokens.
- CSRF tokens and OAuth state: HMAC-SHA256 under SECRET_KEY.
- MFA secrets: AES-256-GCM under DATA_ENCRYPTION_KEY.
"""

import base64
import hashlib
import hmac
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_hasher = PasswordHasher()
# Verifying against this when an account has no password (or does not exist) keeps the time
# of a failed sign-in the same either way, so timing does not reveal which emails exist.
_DUMMY_HASH = _hasher.hash(secrets.token_urlsafe(16))


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def sign(secret: str, value: str) -> str:
    mac = hmac.new(secret.encode(), value.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode()


def signature_matches(secret: str, value: str, signature: str) -> bool:
    return hmac.compare_digest(sign(secret, value), signature)


def _aes(key_b64: str) -> AESGCM:
    key = base64.urlsafe_b64decode(key_b64)
    if len(key) != 32:
        raise ValueError("DATA_ENCRYPTION_KEY must decode to 32 bytes")
    return AESGCM(key)


def encrypt(key_b64: str, plaintext: str) -> str:
    nonce = secrets.token_bytes(12)
    sealed = _aes(key_b64).encrypt(nonce, plaintext.encode(), None)
    return base64.urlsafe_b64encode(nonce + sealed).decode()


def decrypt(key_b64: str, token: str) -> str:
    """Raises ValueError if the data was altered or sealed with another key."""
    try:
        raw = base64.urlsafe_b64decode(token)
        return _aes(key_b64).decrypt(raw[:12], raw[12:], None).decode()
    except InvalidTag as exc:
        raise ValueError("encrypted value failed its integrity check") from exc

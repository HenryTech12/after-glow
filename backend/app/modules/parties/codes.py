"""Party codes (spec 8.9): GLOW-XXXX-XXXX, 8 random characters from an alphabet without the
look-alikes 0/O/1/I/L (31^8, about 8.5e11 codes). Looked up by a keyed hash, so the table
alone says nothing; the host's copy is sealed with the data key."""

import hashlib
import hmac
import re
import secrets

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
PREFIX = "GLOW"
LENGTH = 8
_SEPARATORS = re.compile(r"[\s-]+")


def generate() -> str:
    body = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
    return f"{PREFIX}-{body[:4]}-{body[4:]}"


def normalise(raw: str) -> str | None:
    """The canonical code for what someone typed, or None. Case and spacing don't matter and
    the prefix is optional (L and O are not in the alphabet, so no body starts with GLOW).
    Look-alikes are refused rather than guessed."""
    text = _SEPARATORS.sub("", raw.upper())[:40]
    if text.startswith(PREFIX):
        text = text[len(PREFIX) :]
    if len(text) != LENGTH or any(ch not in ALPHABET for ch in text):
        return None
    return f"{PREFIX}-{text[:4]}-{text[4:]}"


def digest(secret: str, code: str) -> bytes:
    return hmac.new(secret.encode(), f"party-code:{code}".encode(), hashlib.sha256).digest()

"""Field validators that give the same plain messages the web app shows (no "Value error, ")."""

import re

from pydantic_core import PydanticCustomError

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def fail(message: str) -> PydanticCustomError:
    return PydanticCustomError("value_error", message)


def email(value: object) -> str:
    text = value.strip().lower() if isinstance(value, str) else ""
    if len(text) > 254 or not EMAIL_RE.match(text):
        raise fail("Enter a valid email address.")
    return text


def new_password(value: object) -> str:
    if not isinstance(value, str) or len(value) < 8:
        raise fail("Use at least 8 characters.")
    if len(value) > 128:
        raise fail("Use at most 128 characters.")
    if not re.search(r"[A-Za-z]", value) or not re.search(r"\d", value):
        raise fail("Use letters and at least one number.")
    return value


def display_name(value: object, limit: int = 40) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not 1 <= len(text) <= limit:
        raise fail(f"Enter a name up to {limit} characters.")
    return text

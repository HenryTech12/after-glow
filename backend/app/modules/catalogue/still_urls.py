"""Addresses of episode stills (D-104) on the media edge's public art path."""

from app.core.config import get_settings

WIDTHS = (320, 640, 1280)


def art_urls(key: str | None) -> tuple[str | None, str | None]:
    """(src, srcset) for a still stored under `key`, or (None, None) when there is none."""
    if not key:
        return None, None
    base = f"{get_settings().media_public_url.rstrip('/')}/a/{key}"
    return f"{base}-640.webp", ", ".join(f"{base}-{w}.webp {w}w" for w in WIDTHS)

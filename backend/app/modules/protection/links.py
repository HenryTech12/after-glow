"""Pirated-copy links (D-124): checked, normalised (so one copy is one case) and sorted by
platform. A link is never fetched by the server: it is only stored for staff to open."""

import hashlib
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from app.core.errors import AppError

_HOSTS = {
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "telegram": ("t.me", "telegram.me", "telegram.org", "telegram.dog"),
    "facebook": ("facebook.com", "fb.com", "fb.watch", "fb.me"),
    "tiktok": ("tiktok.com",),
}
# Tracking parameters that make one copy look like many.
_NOISE = {
    "si",
    "feature",
    "fbclid",
    "igshid",
    "pp",
    "ab_channel",
    "is_from_webapp",
    "sender_device",
}


def _bad() -> AppError:
    return AppError("LINK_INVALID", "Paste the full link to the copy, starting with https://", 422)


def _host(netloc: str) -> str:
    host = netloc.rsplit("@", 1)[-1].split(":", 1)[0].lower().rstrip(".")
    for prefix in ("www.", "m.", "mobile.", "vm.", "vt.", "web."):
        if host.startswith(prefix):
            host = host[len(prefix) :]
    return host


def platform_of(url: str) -> str:
    host = _host(urlsplit(url).netloc)
    for platform, hosts in _HOSTS.items():
        if any(host == h or host.endswith(f".{h}") for h in hosts):
            return platform
    return "website"


def clean(raw: str) -> str:
    """The link as given, checked: http(s), a real host, no credentials, at most 2,000 chars."""
    url = raw.strip()
    if len(url) > 2000:
        raise _bad()
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise _bad()
    if parts.username or parts.password or "." not in parts.hostname:
        raise _bad()
    return url


def key_of(url: str) -> str:
    """The same copy under any spelling: host without www/m, youtu.be expanded, tracking and
    fragment dropped, query sorted."""
    parts = urlsplit(url)
    host = _host(parts.netloc)
    path = parts.path.rstrip("/") or "/"
    query = [
        (k, v) for k, v in parse_qsl(parts.query) if k not in _NOISE and not k.startswith("utm_")
    ]
    if host == "youtu.be":
        host, query, path = "youtube.com", [("v", path.strip("/"))], "/watch"
    elif host == "youtube.com" and path.startswith("/shorts/"):
        query, path = [("v", path.split("/")[2])], "/watch"
    elif host == "youtube.com" and path == "/watch":
        query = [(k, v) for k, v in query if k == "v"]
    normal = urlunsplit(("https", host, path, urlencode(sorted(query)), ""))
    return hashlib.sha256(normal.encode()).hexdigest()

"""YouTube Data API v3, for the daily search for suspected copies (D-126). Read-only: search.list
(100 quota units a call) and videos.list for durations (1 unit per 50 videos). The free quota is
10,000 units a day, reset at midnight Pacific time. Off when YOUTUBE_API_KEY is unset."""

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from app.core.config import Settings


class YouTubeError(Exception):
    pass


class QuotaExceeded(YouTubeError):
    pass


@dataclass(frozen=True)
class Video:
    id: str
    title: str
    channel_id: str
    channel_title: str
    published_at: datetime | None


_DURATION = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


def parse_duration(value: str) -> int | None:
    """ISO 8601 durations as YouTube gives them (PT1H42M7S, P1DT2H), in seconds."""
    m = _DURATION.match(value or "")
    if not m or not any(m.groups()):
        return None
    d, h, mi, s = (int(g or 0) for g in m.groups())
    return ((d * 24 + h) * 60 + mi) * 60 + s


def _when(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _items(body: dict[str, object]) -> list[dict[str, Any]]:
    items = body.get("items")
    return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []


class YouTube:
    def __init__(self, http: httpx.AsyncClient, key: str, base_url: str) -> None:
        self._http = http
        self._key = key
        self._base = base_url.rstrip("/")

    async def _get(self, path: str, params: dict[str, str]) -> dict[str, object]:
        try:
            res = await self._http.get(
                f"{self._base}/{path}", params={**params, "key": self._key}, timeout=15
            )
        except httpx.HTTPError as exc:
            raise YouTubeError(type(exc).__name__) from exc
        if res.status_code == 403 and "quota" in res.text.lower():
            raise QuotaExceeded("daily quota used up")
        if res.status_code != 200:
            raise YouTubeError(f"HTTP {res.status_code}")
        body = res.json()
        if not isinstance(body, dict):
            raise YouTubeError("unexpected body")
        return body

    async def search(self, query: str, max_results: int = 25) -> list[Video]:
        body = await self._get(
            "search",
            {
                "part": "snippet",
                "type": "video",
                "q": query,
                "maxResults": str(max_results),
                "order": "relevance",
            },
        )
        out = []
        for item in _items(body):
            vid = (item.get("id") or {}).get("videoId")
            snippet = item.get("snippet") or {}
            if isinstance(vid, str) and isinstance(snippet, dict):
                out.append(
                    Video(
                        id=vid[:20],
                        title=str(snippet.get("title") or "")[:300],
                        channel_id=str(snippet.get("channelId") or "")[:40],
                        channel_title=str(snippet.get("channelTitle") or "")[:200],
                        published_at=_when(snippet.get("publishedAt")),
                    )
                )
        return out

    async def durations(self, ids: list[str]) -> dict[str, int]:
        out: dict[str, int] = {}
        for start in range(0, len(ids), 50):
            body = await self._get(
                "videos", {"part": "contentDetails", "id": ",".join(ids[start : start + 50])}
            )
            for item in _items(body):
                seconds = parse_duration(str((item.get("contentDetails") or {}).get("duration")))
                if isinstance(item.get("id"), str) and seconds is not None:
                    out[item["id"]] = seconds
        return out


def youtube_from_settings(settings: Settings, http: httpx.AsyncClient) -> YouTube | None:
    if not settings.youtube_api_key:
        return None
    return YouTube(http, settings.youtube_api_key, settings.youtube_base_url)

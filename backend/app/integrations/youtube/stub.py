"""A stand-in for the YouTube Data API, for development, tests and CI only (D-126).

There is no key in CI and a test must not use the real quota. This app answers the two calls
`YouTube` makes, in the shapes it reads. For any query it returns three videos derived from the
query: a full-length upload by a stranger (a suspect), a two-minute trailer (too short to be a
copy) and an upload by the channel `UC_afterglow_official` (ours, never a suspect).
POST /_stub/quota {"exceeded": bool} makes searches fail the way an exhausted quota does.
Settings refuse a non-Google base URL when deployed, so a deployed API can't talk to it.

Run it: `python -m app.integrations.youtube.stub` (YOUTUBE_STUB_PORT, default 9300).
"""

import hashlib
import os
import re
from dataclasses import dataclass

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

OWN_CHANNEL = "UC_afterglow_official"
_DURATIONS = {"f": "PT1H38M12S", "t": "PT2M10S", "o": "PT1H40M"}


@dataclass
class StubState:
    quota_exceeded: bool = False
    searches: int = 0


def _name(query: str) -> str:
    quoted = re.search(r'"([^"]+)"', query)
    return quoted.group(1) if quoted else query


def create_stub(state: StubState | None = None) -> FastAPI:
    state = state or StubState()
    app = FastAPI(title="YouTube stand-in")

    @app.get("/search")
    async def search(q: str, key: str = "") -> JSONResponse:
        if not key:
            return JSONResponse({"error": {"code": 400, "message": "API key missing"}}, 400)
        if state.quota_exceeded:
            return JSONResponse(
                {"error": {"code": 403, "errors": [{"reason": "quotaExceeded"}]}}, 403
            )
        state.searches += 1
        name = _name(q)
        base = hashlib.sha256(name.lower().encode()).hexdigest()[:9]
        items = [
            (f"{base}f", f"{name} FULL MOVIE (HD) latest", "UC_stranger_uploads", "Movie Hub"),
            (f"{base}t", f"{name} | Official Trailer", "UC_trailers_daily", "Trailers Daily"),
            (f"{base}o", f"{name}", OWN_CHANNEL, "Afterglow"),
        ]
        return JSONResponse(
            {
                "items": [
                    {
                        "id": {"kind": "youtube#video", "videoId": vid},
                        "snippet": {
                            "title": title,
                            "channelId": channel,
                            "channelTitle": channel_title,
                            "publishedAt": "2026-12-01T10:00:00Z",
                        },
                    }
                    for vid, title, channel, channel_title in items
                ]
            }
        )

    @app.get("/videos")
    async def videos(id: str, key: str = "") -> JSONResponse:
        ids = [v for v in id.split(",") if v]
        return JSONResponse(
            {
                "items": [
                    {"id": v, "contentDetails": {"duration": _DURATIONS.get(v[-1], "PT5M")}}
                    for v in ids
                ]
            }
        )

    @app.post("/_stub/quota")
    async def quota(request: Request) -> dict[str, bool]:
        body = await request.json()
        state.quota_exceeded = bool(body.get("exceeded"))
        return {"exceeded": state.quota_exceeded}

    return app


def main() -> None:  # pragma: no cover - a dev/CI process
    import uvicorn

    uvicorn.run(
        create_stub(), host="127.0.0.1", port=int(os.environ.get("YOUTUBE_STUB_PORT", "9300"))
    )


if __name__ == "__main__":  # pragma: no cover
    main()

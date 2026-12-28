"""Public catalogue reads (spec 8.3 to 8.6): home, facets, browse, title pages, similar titles,
search and people. Guests and accounts alike; every answer is for the viewer's territory and age
ceiling (D-067) and is served from the Redis cache when it can be."""

import re
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel
from redis.exceptions import RedisError

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import (
    VIEWER_COUNTRY_HEADER,
    VIEWER_MAX_AGE_HEADER,
    AppSettings,
    DbSession,
    RedisClient,
    client_ip,
    rendered_for_viewer,
)
from app.core.rate_limit import Limit, enforce
from app.modules.auth.deps import CurrentViewer, Viewer
from app.modules.catalogue import search as search_service
from app.modules.catalogue import service
from app.modules.catalogue.cache import Scope, cached, version
from app.modules.catalogue.schemas import (
    Facets,
    HomeFeed,
    PopularSearches,
    SearchResults,
    SortOrder,
    TitleDetail,
    TitleKind,
    TitlePage,
)
from app.modules.profiles.models import Profile

router = APIRouter(prefix=API_PREFIX, tags=["catalogue"])

SEARCH_LIMIT = Limit("search", 60, 60)
_COUNTRY = re.compile(r"^[A-Z]{2}$")
# Cloudflare's codes for "unknown" and Tor: no real territory.
_NOT_A_COUNTRY = {"XX", "T1"}


def territory_of(request: Request, settings: Settings) -> str:
    """The viewer's country: named by the web app's server for a page it renders (RENDER_KEY),
    else the CDN's country header (COUNTRY_HEADER), else DEFAULT_TERRITORY."""
    candidates: list[str] = []
    if rendered_for_viewer(request):
        candidates.append(request.headers.get(VIEWER_COUNTRY_HEADER, ""))
    elif settings.country_header:
        candidates.append(request.headers.get(settings.country_header, ""))
    for raw in candidates:
        code = raw.strip().upper()
        if _COUNTRY.match(code) and code not in _NOT_A_COUNTRY:
            return code
    return settings.default_territory


_CITY_JUNK = re.compile(r"[\x00-\x1f\x7f<>]")


def city_of(request: Request, settings: Settings) -> str | None:
    """The viewer's city from the CDN's city header (CITY_HEADER, e.g. Cloudflare's cf-ipcity),
    trusted on the same terms as the country header (D-091). Unset or empty: None."""
    if not settings.city_header:
        return None
    raw = request.headers.get(settings.city_header, "")
    city = " ".join(_CITY_JUNK.sub("", raw).split())[:80]
    return city or None


def _named_ceiling(request: Request) -> tuple[bool, int | None]:
    """A cached server render (D-069) names the age ceiling it is for, with RENDER_KEY: it
    carries no viewer's cookie. Returns (named, ceiling)."""
    if not rendered_for_viewer(request):
        return False, None
    raw = request.headers.get(VIEWER_MAX_AGE_HEADER, "").strip().lower()
    if raw == "none":
        return True, None
    if raw.isdigit() and 0 <= int(raw) <= 21:
        return True, int(raw)
    return False, None


async def viewer_scope(
    request: Request, viewer: CurrentViewer, db: DbSession, settings: AppSettings
) -> Scope:
    return await scope_of(request, viewer, db, settings)


async def scope_of(request: Request, viewer: Viewer, db: DbSession, settings: Settings) -> Scope:
    named, ceiling = _named_ceiling(request)
    if named:
        return Scope(territory=territory_of(request, settings), ceiling=ceiling)
    if viewer.session is not None and viewer.user is not None and viewer.session.profile_id:
        profile = await db.get(Profile, viewer.session.profile_id)
        if profile is not None and profile.user_id == viewer.user.id:
            ceiling = profile.max_age
    return Scope(territory=territory_of(request, settings), ceiling=ceiling)


ViewerScope = Annotated[Scope, Depends(viewer_scope)]
TitleKey = Annotated[str, Path(min_length=1, max_length=120)]


class CatalogueRead:
    """Serves one cached read: the answer is JSON text, straight from Redis on a hit."""

    def __init__(self, db: DbSession, redis: RedisClient, settings: AppSettings) -> None:
        self.db = db
        self.redis = redis
        self.ttl = settings.catalogue_cache_ttl
        self.stale = settings.playback_stale_seconds

    async def __call__(
        self,
        name: str,
        scope: Scope,
        params: dict[str, Any],
        build: Callable[[], Awaitable[BaseModel]],
    ) -> Response:
        async def compute() -> str:
            return (await build()).model_dump_json()

        body = await cached(
            self.redis,
            name=name,
            scope=scope,
            params=params,
            ttl=self.ttl,
            compute=compute,
            next_boundary=lambda: service.next_boundary(self.db),
        )
        return Response(
            content=body,
            media_type="application/json",
            # Personal to the viewer's territory and profile: never in a shared cache.
            headers={"cache-control": "private, no-store"},
        )


Read = Annotated[CatalogueRead, Depends()]


class RenderScope(BaseModel):
    """What a server render of a catalogue page depends on, for the web server's cache (D-069):
    the viewer's territory and age ceiling, whether they are signed in, and the catalogue
    version (generation and next licence boundary). `version` is null without Redis: then
    nothing should be cached."""

    territory: str
    age_ceiling: int | None
    signed_in: bool
    version: str | None


@router.get("/catalogue/scope", response_model=RenderScope)
async def render_scope(
    scope: ViewerScope, viewer: CurrentViewer, read: Read, redis: RedisClient
) -> Response:
    try:
        current: str | None = await version(redis, lambda: service.next_boundary(read.db))
    except RedisError:
        current = None
    body = RenderScope(
        territory=scope.territory,
        age_ceiling=scope.ceiling,
        signed_in=viewer.user is not None,
        version=current,
    )
    return Response(
        content=body.model_dump_json(),
        media_type="application/json",
        headers={"cache-control": "private, no-store"},
    )


@router.get("/home", response_model=HomeFeed)
async def home(scope: ViewerScope, read: Read) -> Response:
    return await read(
        "home",
        scope,
        {},
        lambda: service.home(read.db, scope, read.redis, read.stale),
    )


@router.get("/catalogue/facets", response_model=Facets)
async def facets(scope: ViewerScope, read: Read) -> Response:
    return await read("facets", scope, {}, lambda: service.facets(read.db, scope))


def _ids(value: str | None) -> tuple[str, ...] | None:
    if value is None:
        return None
    return tuple(dict.fromkeys(v.strip() for v in value.split(",") if v.strip()))[:50]


@router.get("/titles", response_model=TitlePage)
async def list_titles(
    scope: ViewerScope,
    read: Read,
    kind: TitleKind | None = None,
    genre: Annotated[str | None, Query(max_length=40)] = None,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    language: Annotated[str | None, Query(max_length=8)] = None,
    mood: Annotated[str | None, Query(max_length=40)] = None,
    subtitles: Annotated[str | None, Query(max_length=8)] = None,
    year_from: Annotated[int | None, Query(ge=1900, le=2100)] = None,
    year_to: Annotated[int | None, Query(ge=1900, le=2100)] = None,
    min_rating: Annotated[float | None, Query(ge=0, le=5)] = None,
    max_runtime: Annotated[int | None, Query(ge=1, le=600)] = None,
    sort: SortOrder = "popular",
    ids: Annotated[str | None, Query(max_length=2000)] = None,
    cursor: Annotated[str | None, Query(max_length=400)] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> Response:
    q = service.TitleQuery(
        kind=kind,
        genre=genre,
        country=country,
        language=language,
        mood=mood,
        subtitles=subtitles,
        year_from=year_from,
        year_to=year_to,
        min_rating=min_rating,
        max_runtime=max_runtime,
        sort=sort,
        ids=_ids(ids),
        cursor=cursor,
        limit=limit,
    )
    return await read("titles", scope, q.__dict__, lambda: service.list_titles(read.db, q, scope))


@router.get("/titles/{key}", response_model=TitleDetail)
async def title(key: TitleKey, scope: ViewerScope, read: Read) -> Response:
    return await read(
        "title", scope, {"key": key}, lambda: service.title_detail(read.db, key, scope)
    )


@router.get("/titles/{key}/similar", response_model=TitlePage)
async def similar(key: TitleKey, scope: ViewerScope, read: Read) -> Response:
    async def build() -> TitlePage:
        return TitlePage(items=await service.similar(read.db, key, scope), next_cursor=None)

    return await read("similar", scope, {"key": key}, build)


@router.get("/people/{slug}/titles", response_model=TitlePage)
async def person_titles(
    slug: Annotated[str, Path(max_length=120)], scope: ViewerScope, read: Read
) -> Response:
    async def build() -> TitlePage:
        return TitlePage(items=await service.person_titles(read.db, slug, scope), next_cursor=None)

    return await read("person", scope, {"slug": slug}, build)


@router.get("/search", response_model=SearchResults)
async def search(
    request: Request,
    scope: ViewerScope,
    read: Read,
    q: Annotated[str, Query(max_length=200)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> Response:
    await enforce(read.redis, SEARCH_LIMIT, client_ip(request), "Too many searches. Wait a moment.")
    response = await read(
        "search",
        scope,
        {"q": q.strip().lower(), "limit": limit},
        lambda: search_service.search(read.db, q, scope, limit),
    )
    await search_service.count_search(
        read.redis, scope.territory, SearchResults.model_validate_json(bytes(response.body))
    )
    return response


@router.get("/search/popular", response_model=PopularSearches)
async def popular(scope: ViewerScope, read: Read) -> Response:
    return await read(
        "popular", scope, {}, lambda: search_service.popular(read.db, read.redis, scope)
    )

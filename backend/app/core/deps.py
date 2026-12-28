"""Request-scoped dependencies: database session, Redis, settings, outbound HTTP."""

import hmac
import ipaddress
from collections.abc import AsyncIterator, Mapping
from typing import Annotated

import httpx
from fastapi import Depends, Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings


async def _db(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.db.sessionmaker() as session:
        yield session


def _redis(request: Request) -> Redis:
    redis: Redis = request.app.state.redis
    return redis


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _http(request: Request) -> httpx.AsyncClient:
    client: httpx.AsyncClient = request.app.state.http
    return client


DbSession = Annotated[AsyncSession, Depends(_db)]
RedisClient = Annotated[Redis, Depends(_redis)]
AppSettings = Annotated[Settings, Depends(_settings)]
HttpClient = Annotated[httpx.AsyncClient, Depends(_http)]


RENDER_KEY_HEADER = "x-afterglow-render-key"
VIEWER_IP_HEADER = "x-afterglow-viewer-ip"
VIEWER_COUNTRY_HEADER = "x-afterglow-viewer-country"
# A cached server render names the age ceiling it is for (D-069): a number, or "none".
VIEWER_MAX_AGE_HEADER = "x-afterglow-viewer-max-age"


def rendered_for_viewer(request: Request) -> bool:
    """The request comes from the web app's server, rendering a page for a viewer (RENDER_KEY)."""
    settings: Settings = request.app.state.settings
    given = request.headers.get(RENDER_KEY_HEADER, "").encode()
    keys = [k for k in (settings.render_key, settings.render_key_previous) if k]
    if not keys or not given:
        return False
    # Constant time, and every configured key is compared, so timing reveals neither the key
    # nor which of the two matched.
    matches = [hmac.compare_digest(given, k.encode()) for k in keys]
    return any(matches)


def edge_client_ip(headers: Mapping[str, str], peer: str | None, settings: Settings) -> str:
    """The visitor's address: the edge's header when one is trusted (CLIENT_IP_HEADER), else
    the socket peer (D-096). A malformed header value falls back to the peer."""
    if settings.client_ip_header:
        named = headers.get(settings.client_ip_header, "").strip()
        try:
            return str(ipaddress.ip_address(named))
        except ValueError:
            pass
    return peer or "unknown"


def client_ip(request: Request) -> str:
    if rendered_for_viewer(request):
        named = request.headers.get(VIEWER_IP_HEADER, "").strip()
        try:
            return str(ipaddress.ip_address(named))
        except ValueError:
            pass
    settings: Settings = request.app.state.settings
    return edge_client_ip(
        request.headers, request.client.host if request.client else None, settings
    )

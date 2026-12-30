from collections.abc import AsyncIterator

import pytest
from asgi_lifespan import LifespanManager
from fastapi import Query
from httpx import ASGITransport, AsyncClient

from app.core.errors import AppError
from app.main import create_app
from tests.conftest import make_settings


@pytest.fixture
async def app_client() -> AsyncIterator[AsyncClient]:
    app = create_app(make_settings())

    @app.get("/api/v1/_test/domain-error")
    async def domain_error() -> None:
        raise AppError("TITLE_NOT_AVAILABLE_IN_REGION", "Not available here", 403)

    @app.get("/api/v1/_test/validated")
    async def validated(limit: int = Query(ge=1, le=50)) -> dict[str, int]:
        return {"limit": limit}

    @app.get("/api/v1/_test/crash")
    async def crash() -> None:
        raise RuntimeError("boom")

    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        yield client


async def test_domain_error_uses_envelope_with_request_id(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/_test/domain-error")
    assert response.status_code == 403
    error = response.json()["error"]
    assert error["code"] == "TITLE_NOT_AVAILABLE_IN_REGION"
    assert error["message"] == "Not available here"
    assert error["request_id"] == response.headers["x-request-id"]


async def test_not_found_uses_envelope(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/does-not-exist")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"


async def test_validation_error_lists_fields(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/_test/validated", params={"limit": 500})
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"][0]["loc"] == ["query", "limit"]


async def test_unhandled_error_is_500_envelope_without_internals(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/_test/crash")
    assert response.status_code == 500
    body = response.json()
    assert body["error"]["code"] == "INTERNAL_ERROR"
    assert "boom" not in response.text
    assert body["error"]["request_id"] == response.headers["x-request-id"]


async def test_valid_incoming_request_id_is_echoed(app_client: AsyncClient) -> None:
    response = await app_client.get(
        "/api/v1/health/live", headers={"x-request-id": "client-abc-12345"}
    )
    assert response.headers["x-request-id"] == "client-abc-12345"


async def test_malformed_incoming_request_id_is_replaced(app_client: AsyncClient) -> None:
    response = await app_client.get(
        "/api/v1/health/live", headers={"x-request-id": "bad id\nwith newline"}
    )
    assert response.headers["x-request-id"] != "bad id\nwith newline"
    assert len(response.headers["x-request-id"]) == 32


async def test_security_headers_present(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/health/live")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert "strict-transport-security" not in response.headers


async def test_cors_allows_configured_origin_only(app_client: AsyncClient) -> None:
    allowed = await app_client.options(
        "/api/v1/health/live",
        headers={"origin": "http://localhost:3000", "access-control-request-method": "GET"},
    )
    denied = await app_client.options(
        "/api/v1/health/live",
        headers={"origin": "https://evil.example", "access-control-request-method": "GET"},
    )
    assert allowed.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "access-control-allow-origin" not in denied.headers


async def test_cors_lets_the_web_app_read_download_names(app_client: AsyncClient) -> None:
    # Statements and exports are fetched from the web app's origin; without this the browser
    # hides Content-Disposition and every download gets a generic name.
    response = await app_client.get(
        "/api/v1/health/live", headers={"origin": "http://localhost:3000"}
    )
    exposed = response.headers["access-control-expose-headers"].lower().split(", ")
    assert "content-disposition" in exposed


async def test_metrics_exposes_route_templates(app_client: AsyncClient) -> None:
    await app_client.get("/api/v1/health/live")
    response = await app_client.get("/metrics")
    assert response.status_code == 200
    assert 'route="/api/v1/health/live"' in response.text


async def test_openapi_is_served_under_api_prefix(app_client: AsyncClient) -> None:
    response = await app_client.get("/api/v1/openapi.json")
    assert response.status_code == 200
    assert "/api/v1/health/ready" in response.json()["paths"]

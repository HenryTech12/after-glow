"""Operations (D-095): error tracking for the API and workers, JSON logs from workers."""

import json
import logging
from typing import Any

import pytest

from app.core import logging as app_logging
from app.core.context import request_id_var
from tests.conftest import make_settings


def test_sentry_is_off_without_a_dsn(monkeypatch: pytest.MonkeyPatch) -> None:
    import sentry_sdk

    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    app_logging.init_sentry(make_settings())
    assert calls == []


def test_sentry_sends_no_personal_data_and_tags_the_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sentry_sdk

    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    app_logging.init_sentry(
        make_settings(sentry_dsn="https://key@o1.ingest.sentry.io/2", release="abc1234")
    )
    (kw,) = calls
    assert kw["data_collection"]["user_info"] is False
    assert kw["data_collection"]["cookies"] == {"mode": "off"}
    assert kw["data_collection"]["url_query_params"] == {"mode": "off"}
    assert kw["max_request_body_size"] == "never"
    assert kw["environment"] == "test"
    assert kw["release"] == "abc1234"
    token = request_id_var.set("req-12345678")
    try:
        event = kw["before_send"]({"message": "boom"}, {})
    finally:
        request_id_var.reset(token)
    assert event["tags"]["request_id"] == "req-12345678"


def test_workers_log_json_and_start_sentry(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from celery.signals import beat_init, celeryd_init, setup_logging

    from app.workers import celery_app as module

    started: list[object] = []
    monkeypatch.setattr(module, "init_sentry", lambda s: started.append(s))
    setup_logging.send(sender=None)
    logging.getLogger("afterglow.worker").warning("encode_done", extra={"job": 7})
    line = capsys.readouterr().out.strip().splitlines()[-1]
    assert json.loads(line) | {"ts": ""} == {
        "ts": "",
        "level": "WARNING",
        "logger": "afterglow.worker",
        "message": "encode_done",
        "job": 7,
    }
    celeryd_init.send(sender=None)
    beat_init.send(sender=None)
    assert len(started) == 2


async def test_staging_api_sends_hsts() -> None:
    from tests.conftest import _client_for
    from tests.test_config import DEPLOYED

    async for client in _client_for(make_settings(**{**DEPLOYED, "environment": "staging"})):
        response = await client.get("/api/v1/health/live")
        assert response.headers["strict-transport-security"].startswith("max-age=63072000")
        assert response.headers["content-security-policy"] == (
            "default-src 'none'; frame-ancestors 'none'"
        )


def test_edge_ip_header_is_trusted_only_when_configured() -> None:
    from app.core.deps import edge_client_ip

    trusted = make_settings(client_ip_header="cf-connecting-ip")
    headers = {"cf-connecting-ip": "102.89.3.4"}
    assert edge_client_ip(headers, "172.18.0.5", trusted) == "102.89.3.4"
    # Not configured: a visitor's own header is ignored, the socket peer counts.
    assert edge_client_ip(headers, "172.18.0.5", make_settings()) == "172.18.0.5"
    # Malformed or missing: the peer, never the junk value.
    assert edge_client_ip({"cf-connecting-ip": "1.2.3.4, 5.6.7.8"}, "10.0.0.1", trusted) == (
        "10.0.0.1"
    )
    assert edge_client_ip({}, None, trusted) == "unknown"
    assert edge_client_ip({"cf-connecting-ip": "2c0f:f5c0::1"}, "x", trusted) == "2c0f:f5c0::1"

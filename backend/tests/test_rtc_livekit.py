"""The LiveKit integration (D-081): access tokens grant only what a party member needs (join,
subscribe, microphone, and the camera only with a slot; never data, recording or screen
sharing), admin tokens are scoped to one room, and the RoomService calls work against a real
LiveKit server (the CI job runs livekit/livekit-server in dev mode; LIVEKIT_TEST_URL)."""

import os
import time

import httpx
import pytest

from app.core.config import Settings
from app.integrations.rtc import Grant, LiveKit, read_jwt, sign_jwt
from tests.conftest import make_settings

LIVEKIT = os.environ.get("LIVEKIT_TEST_URL", "http://localhost:7880")


def settings() -> Settings:
    return make_settings(livekit_api_url=LIVEKIT, livekit_url=LIVEKIT.replace("http", "ws"))


def test_jwts_round_trip_and_refuse_another_key() -> None:
    token = sign_jwt("one-secret", {"sub": "x"})
    assert read_jwt("one-secret", token) == {"sub": "x"}
    with pytest.raises(ValueError, match="bad signature"):
        read_jwt("another-secret", token)


async def test_a_members_token_grants_only_voice_until_they_hold_a_camera_slot() -> None:
    s = settings()
    async with httpx.AsyncClient() as client:
        lk = LiveKit(s, client)
        voice = read_jwt(
            s.livekit_api_secret,
            lk.token(
                Grant(room="party-pt_1", identity="pp_ab", name="Ada", camera=False, seconds=600)
            ),
        )
        camera = read_jwt(
            s.livekit_api_secret,
            lk.token(
                Grant(room="party-pt_1", identity="pp_ab", name="Ada", camera=True, seconds=600)
            ),
        )
    assert voice["iss"] == s.livekit_api_key and voice["sub"] == "pp_ab"
    assert voice["exp"] - time.time() <= 600
    video = voice["video"]
    assert video["room"] == "party-pt_1" and video["roomJoin"] and video["canSubscribe"]
    assert video["canPublishSources"] == ["microphone"]
    assert camera["video"]["canPublishSources"] == ["microphone", "camera"]
    # No data channel (chat is ours, moderated), no recording, no admin, no screen share.
    assert video["canPublishData"] is False
    for grant in ("roomRecord", "roomAdmin", "roomCreate", "roomList"):
        assert grant not in video


async def test_room_service_calls_work_against_livekit() -> None:
    s = settings()
    async with httpx.AsyncClient() as client:
        lk = LiveKit(s, client)
        try:
            await client.get(LIVEKIT, timeout=2)
        except httpx.HTTPError:
            pytest.fail(f"No LiveKit server at {LIVEKIT} (docker compose --profile rtc up)")
        room = f"party-test-{time.time_ns()}"
        # An empty room: nothing to mute; a participant who isn't there is already gone.
        assert await lk.mute(room, "pp_nobody", "audio") == 0
        assert await lk.mute_all(room, "pp_host") == 0
        await lk.set_camera(room, "pp_nobody", True)
        await lk.remove(room, "pp_nobody")
        await lk.close(room)


async def test_a_wrong_secret_is_refused_by_livekit() -> None:
    from app.integrations.rtc import CallUnavailable

    s = make_settings(livekit_api_url=LIVEKIT, livekit_api_secret="not-the-right-secret-at-all")
    async with httpx.AsyncClient() as client:
        with pytest.raises(CallUnavailable):
            await LiveKit(s, client)._participants("party-x")

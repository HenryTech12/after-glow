"""Studio subtitles over HTTP (D-073): who may read and change them, drafts reviewed before they
go live, edits that do not overwrite someone else's, creator uploads, the WebVTT written to
storage, withdraw, retry and delete, all audit-logged. The cut is made ready directly here (the
sandbox tests cover transcription itself)."""

import base64
import json
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.integrations.storage import Storage
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, sql
from tests.test_catalogue_studio_api import new_title, staff
from tests.test_uploads_api import DATA, OKADA, S, body, complete, put_parts
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued
from tests.test_uploads_api import settings as settings

_ = (editor, queued, settings)

DRAFT_CUES = [[1.0, 2.5, "Ẹ káàbọ̀"], [3.0, 4.0, "Welcome home"]]


async def ready_cut(browser: Browser, title_id: str = OKADA, duration: float = 60.0) -> str:
    """An upload whose check passed: a ready cut of `duration` seconds. Returns its asset id."""
    u = (await browser.post(f"{S}/uploads", json=body(title_id, DATA))).json()
    etags = await put_parts(browser, u["id"], DATA)
    assert (await complete(browser, u["id"], DATA, etags)).status_code == 200
    await sql(
        "UPDATE media_assets SET status = 'ready', duration_sec = :d, probe = '{}'::jsonb "
        "WHERE title_id = :t",
        d=duration,
        t=title_id,
    )
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        asset = (
            await conn.execute(
                text("SELECT id FROM media_assets WHERE title_id = :t ORDER BY created_at DESC"),
                {"t": title_id},
            )
        ).scalar_one()
    await engine.dispose()
    return str(asset)


async def auto_track(
    asset_id: str,
    title_id: str = OKADA,
    *,
    order: int = 0,
    status: str = "draft",
    language: str = "yor",
    cues: list[list[Any]] | None = None,
) -> str:
    track_id = f"sub_test{order}{status[:3]}"
    made = DRAFT_CUES if cues is None else cues
    await sql(
        "INSERT INTO subtitle_tracks (id, title_id, asset_id, origin, audio_order, language, "
        "label, status, progress, attempts, cues, cue_count, version, engine, error) VALUES "
        "(:id, :t, :a, 'auto', :o, :lang, 'Yoruba (auto)', :s, :p, 1, CAST(:c AS jsonb), :n, 2, "
        "'faster-whisper tiny@abc', :e)",
        id=track_id,
        t=title_id,
        a=asset_id,
        o=order,
        lang=language,
        s=status,
        p=1.0 if status == "draft" else 0.0,
        c=json.dumps(made if status == "draft" else None),
        n=len(made) if status == "draft" else 0,
        e="Transcribing failed: boom" if status == "failed" else None,
    )
    return track_id


def tracks_url(title_id: str = OKADA) -> str:
    return f"{S}/titles/{title_id}/subtitles"


def srt_upload(language: str = "en", **changes: Any) -> dict[str, Any]:
    srt = "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:05,000 --> 00:00:06,000\nBye\n"
    data = {"language": language, "format": "srt", "data": base64.b64encode(srt.encode()).decode()}
    data.update(changes)
    return data


async def audit_actions() -> list[str]:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT action FROM audit_logs WHERE action LIKE 'subtitles.%' "
                    "ORDER BY created_at, id"
                )
            )
        ).scalars()
        out = list(rows)
    await engine.dispose()
    return out


async def test_nobody_outside_the_studio_sees_or_changes_subtitles(
    editor: Browser, stack: Stack, queued: list[str]
) -> None:
    asset = await ready_cut(editor)
    track = await auto_track(asset)
    guest = await stack.browser()
    assert (await guest.get(tracks_url())).status_code == 401
    viewer = await stack.signup("viewer@example.com", "Viewer")
    assert (await viewer.get(tracks_url())).status_code == 403
    assert (await viewer.get(f"{tracks_url()}/{track}")).status_code == 403
    assert (await viewer.post(tracks_url(), json=srt_upload())).status_code == 403
    # A moderator reads them but cannot change them.
    mod = await staff(stack, "mod@example.com", "moderator")
    assert (await mod.get(tracks_url())).status_code == 200
    assert (await mod.get(f"{tracks_url()}/{track}")).status_code == 200
    r = await mod.post(f"{tracks_url()}/{track}/approve", json={"version": 2})
    assert r.status_code == 403
    # Another creator's title is not there for them.
    creator = await staff(stack, "maker@example.com", "creator")
    assert (await creator.get(tracks_url())).status_code == 404
    assert (await creator.get(f"{tracks_url()}/{track}")).status_code == 404
    # A track of another title is not found under this one.
    mine = await new_title(creator, "Ɗan Ƙauye")
    assert (await creator.get(f"{tracks_url(mine['id'])}/{track}")).status_code == 404


async def test_a_draft_is_edited_then_approved_and_written_as_webvtt(
    editor: Browser, settings: Settings, queued: list[str]
) -> None:
    asset = await ready_cut(editor)
    track = await auto_track(asset)
    listing = (await editor.get(tracks_url())).json()
    assert listing["asset_id"] == asset
    assert listing["duration_sec"] == 60
    [item] = listing["items"]
    assert item["status"] == "draft"
    assert item["origin"] == "auto"
    assert item["cue_count"] == 2
    detail = (await editor.get(f"{tracks_url()}/{track}")).json()
    assert detail["cues"][0] == {"start": 1.0, "end": 2.5, "text": "Ẹ káàbọ̀"}

    cues = [{"start": 1.0, "end": 2.5, "text": "Ẹ káàbọ̀ o"}, {"start": 3, "end": 4, "text": "<b>"}]
    r = await editor.put(f"{tracks_url()}/{track}", json={"cues": cues, "version": 2})
    assert r.status_code == 200, r.text
    saved = r.json()
    assert saved["version"] == 3
    # Still a draft: nothing is written for viewers until it is approved.
    assert saved["status"] == "draft"
    # An edit made on the old version would overwrite this one: refused.
    r = await editor.put(f"{tracks_url()}/{track}", json={"cues": cues, "version": 2})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "SUBTITLES_CHANGED"
    r = await editor.post(f"{tracks_url()}/{track}/approve", json={"version": 2})
    assert r.json()["error"]["code"] == "SUBTITLES_CHANGED"

    r = await editor.post(f"{tracks_url()}/{track}/approve", json={"version": 3})
    assert r.status_code == 200, r.text
    approved = r.json()
    assert approved["status"] == "ready"
    assert approved["reviewed_by"] == "Editor"
    assert approved["reviewed_at"]
    key = f"titles/{OKADA}/{asset}/subtitles/{track}-v3.vtt"
    vtt = Storage(settings).get_media(key).decode()
    assert vtt == (
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nẸ káàbọ̀ o\n\n"
        "00:00:03.000 --> 00:00:04.000\n&lt;b&gt;\n"
    )
    # Only a draft can be approved.
    r = await editor.post(f"{tracks_url()}/{track}/approve", json={"version": 3})
    assert r.json()["error"]["code"] == "SUBTITLES_NOT_DRAFT"
    # Saving a live track is a review: the new version is written at once, under a new name.
    r = await editor.put(f"{tracks_url()}/{track}", json={"cues": cues[:1], "version": 3})
    assert r.json()["status"] == "ready"
    assert "Ẹ káàbọ̀ o" in Storage(settings).get_media(key.replace("-v3", "-v4")).decode()
    # The old version stays as it was (cached forever).
    assert Storage(settings).get_media(key).decode() == vtt
    # Withdrawn, it is a draft again.
    r = await editor.post(f"{tracks_url()}/{track}/withdraw")
    assert r.json()["status"] == "draft"
    assert await audit_actions() == [
        "subtitles.edited",
        "subtitles.approved",
        "subtitles.edited",
        "subtitles.withdrawn",
    ]


@pytest.mark.parametrize(
    ("cues", "message"),
    [
        ([{"start": 2, "end": 1, "text": "x"}], "Cue 1 needs an end after its start"),
        ([{"start": 0, "end": 61.5, "text": "x"}], "Cue 1 ends after the film does"),
        ([{"start": 0, "end": 1, "text": " "}], "Cue 1 needs text"),
    ],
)
async def test_bad_edits_are_refused_with_the_cue_named(
    editor: Browser, queued: list[str], cues: list[dict[str, Any]], message: str
) -> None:
    track = await auto_track(await ready_cut(editor))
    r = await editor.put(f"{tracks_url()}/{track}", json={"cues": cues, "version": 2})
    assert r.status_code == 422
    assert r.json()["error"]["message"].startswith(message)


async def test_running_failed_and_skipped_tracks(editor: Browser, queued: list[str]) -> None:
    asset = await ready_cut(editor)
    running = await auto_track(asset, order=0, status="running")
    failed = await auto_track(asset, order=1, status="failed")
    skipped = await auto_track(asset, order=2, status="skipped", language="ibo")
    cues = [{"start": 0, "end": 1, "text": "x"}]
    r = await editor.put(f"{tracks_url()}/{running}", json={"cues": cues, "version": 2})
    assert r.json()["error"]["code"] == "SUBTITLES_BUSY"
    # A track speech-to-text could not do can be written by hand: it becomes a draft.
    r = await editor.put(f"{tracks_url()}/{skipped}", json={"cues": cues, "version": 2})
    assert r.json()["status"] == "draft"
    assert r.json()["error"] is None
    # Only a failed auto track is retried; it is queued on the subtitles worker.
    r = await editor.post(f"{tracks_url()}/{running}/retry")
    assert r.json()["error"]["code"] == "SUBTITLES_NOT_FAILED"
    r = await editor.post(f"{tracks_url()}/{failed}/retry")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "queued"
    assert queued[-1].endswith(f":stt:{failed}")
    # Auto tracks stay with the film: they are withdrawn, not deleted.
    r = await editor.delete(f"{tracks_url()}/{failed}")
    assert r.json()["error"]["code"] == "SUBTITLES_AUTO"
    # The job lists its auto subtitles.
    [job] = (await editor.get(f"{S}/jobs")).json()["items"]
    assert [(t["id"], t["status"]) for t in job["subtitles"]] == [
        (running, "running"),
        (failed, "queued"),
        (skipped, "draft"),
    ]


async def test_creators_upload_their_own_subtitles_to_their_own_titles(
    editor: Browser, stack: Stack, settings: Settings, queued: list[str]
) -> None:
    creator = await staff(stack, "maker@example.com", "creator")
    mine = await new_title(creator, "Ɗan Ƙauye")
    url = tracks_url(mine["id"])
    r = await creator.post(url, json=srt_upload())
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "SUBTITLES_NO_VIDEO"
    asset = await ready_cut(creator, mine["id"])
    r = await creator.post(url, json=srt_upload())
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["origin"] == "upload"
    assert first["status"] == "ready"
    assert first["label"] == "English"
    assert first["cues"] == [
        {"start": 1.0, "end": 2.0, "text": "Hello"},
        {"start": 5.0, "end": 6.0, "text": "Bye"},
    ]
    key = f"titles/{mine['id']}/{asset}/subtitles/{first['id']}-v1.vtt"
    assert Storage(settings).get_media(key).startswith(b"WEBVTT")
    # The same language again replaces it.
    again = (await creator.post(url, json=srt_upload(label="English (SDH)"))).json()
    assert again["id"] == first["id"]
    assert again["version"] == 2
    assert again["label"] == "English (SDH)"
    assert len((await creator.get(url)).json()["items"]) == 1
    # Someone else's title is not there for them; neither is a published one to change.
    other = await staff(stack, "other@example.com", "creator")
    assert (await other.post(url, json=srt_upload())).status_code == 404
    await sql("UPDATE titles SET status = 'published' WHERE id = :id", id=mine["id"])
    r = await creator.post(url, json=srt_upload("fr"))
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"
    # Deleting removes the track and every version of its file.
    r = await editor.delete(f"{url}/{first['id']}")
    assert r.status_code == 204
    assert Storage(settings).list_media(f"titles/{mine['id']}/{asset}/subtitles/") == {}
    assert (await editor.get(f"{url}/{first['id']}")).status_code == 404
    assert await audit_actions() == [
        "subtitles.uploaded",
        "subtitles.uploaded",
        "subtitles.deleted",
    ]


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"data": "not base64!"}, "did not arrive whole"),
        ({"format": "vtt"}, "starts with WEBVTT"),
        ({"data": base64.b64encode(b"nothing").decode()}, "No cues"),
        (
            {"data": base64.b64encode(b"1\n01:00:00,000 --> 01:00:01,000\nLate\n").decode()},
            "past the end of the film",
        ),
    ],
)
async def test_bad_uploads_are_refused(
    editor: Browser, queued: list[str], changes: dict[str, Any], message: str
) -> None:
    await ready_cut(editor)
    r = await editor.post(tracks_url(), json=srt_upload(**changes))
    assert r.status_code == 422
    assert message in r.json()["error"]["message"]


async def test_upload_languages_are_checked(editor: Browser, queued: list[str]) -> None:
    await ready_cut(editor)
    for bad in ("english", "EN", "e", "en_GB"):
        assert (await editor.post(tracks_url(), json=srt_upload(bad))).status_code == 422
    r = await editor.post(tracks_url(), json=srt_upload("pt-BR"))
    assert r.status_code == 201, r.text
    assert r.json()["label"] == "Portuguese"

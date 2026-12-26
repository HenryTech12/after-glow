"""Subtitle rules without a server (D-073): cues made from a transcript, checked when edited,
read from .srt and .vtt uploads, written as WebVTT; the transcript check; language mapping."""

import itertools
import json
from typing import Any

import pytest

from app.integrations.stt import Segment, Transcript, TranscriptInvalid, Word, parse_transcript
from app.integrations.stt.languages import language_key, whisper_language
from app.modules.subtitles.cues import (
    MAX_CUE_SECONDS,
    MAX_LINE,
    Cue,
    CueError,
    checked,
    decode,
    from_transcript,
    parse,
    to_vtt,
    wrap,
)
from tests.conftest import make_settings


def words(text: str, start: float = 0.0, step: float = 0.3) -> tuple[Word, ...]:
    out = []
    t = start
    for w in text.split():
        out.append(Word(t, t + step * 0.8, " " + w, 0.9))
        t += step
    return tuple(out)


def transcript(*segments: Segment) -> Transcript:
    return Transcript("en", 0.99, 600.0, "faster-whisper tiny@abc", segments)


def seg(text: str, start: float = 0.0, step: float = 0.3) -> Segment:
    ws = words(text, start, step)
    return Segment(ws[0].start, ws[-1].end, " " + text, ws)


# ---- Cues from a transcript -------------------------------------------------------------


def test_cues_break_at_sentences_and_stay_within_two_lines() -> None:
    text = (
        "The ferry leaves at dawn and nobody on the island knows why. "
        "Adaeze waits by the water with her brother and a lantern that will not stay lit. "
        "They say the tide remembers every name."
    )
    cues = from_transcript(transcript(seg(text)))
    assert len(cues) >= 3
    for c in cues:
        lines = c.text.split("\n")
        assert len(lines) <= 2
        assert all(len(line) <= MAX_LINE for line in lines)
        assert c.end - c.start <= MAX_CUE_SECONDS + 0.01
    # A sentence ends a cue.
    assert cues[0].text.replace("\n", " ").endswith("why.")
    # In order and never overlapping.
    for a, b in itertools.pairwise(cues):
        assert a.end <= b.start


def test_a_long_pause_starts_a_new_cue_and_short_cues_are_held_on_screen() -> None:
    first = seg("Hello there", 1.0)
    second = seg("Who is it", 6.0)
    cues = from_transcript(transcript(first, second))
    assert [c.text for c in cues] == ["Hello there", "Who is it"]
    # Spoken in half a second, shown for at least one.
    assert cues[0].end - cues[0].start >= 1.0
    assert cues[0].end < cues[1].start


def test_no_cue_runs_past_seven_seconds_even_without_punctuation() -> None:
    slow = seg(" ".join(["word"] * 40), 0.0, step=0.6)
    cues = from_transcript(transcript(slow))
    assert len(cues) > 1
    assert all(c.end - c.start <= MAX_CUE_SECONDS + 0.01 for c in cues)


def test_control_characters_are_dropped_and_empty_speech_makes_no_cues() -> None:
    noisy = Segment(
        0, 1, " hi\x00\x1b there", (Word(0, 0.5, " hi\x00", 1), Word(0.5, 1, " th\x1bere", 1))
    )
    assert [c.text for c in from_transcript(transcript(noisy))] == ["hi there"]
    assert from_transcript(transcript()) == []


def test_wrap_balances_two_lines() -> None:
    line = "She kept the letter for twenty years and never once opened it"
    wrapped = wrap(line)
    a, b = wrapped.split("\n")
    assert len(a) <= MAX_LINE and len(b) <= MAX_LINE
    assert abs(len(a) - len(b)) < 12
    assert wrap("Short line") == "Short line"


# ---- Edits -------------------------------------------------------------------------------


def test_edited_cues_are_checked_and_named_by_number() -> None:
    good = checked([{"start": 0, "end": 1.5, "text": " Hi \n there "}, [2, 3, "Bye"]], 10)
    assert good == [Cue(0.0, 1.5, "Hi\nthere"), Cue(2.0, 3.0, "Bye")]
    cases: list[tuple[Any, str]] = [
        ("nope", "list"),
        ([{"start": 2, "end": 1, "text": "x"}], "Cue 1 needs an end after its start"),
        ([{"start": 0, "end": 1, "text": "  "}], "Cue 1 needs text"),
        ([{"start": 0, "end": 99, "text": "x"}], "ends after the film"),
        ([{"start": True, "end": 1, "text": "x"}], "start and an end"),
        ([[0, 1, "a"], [0.5, 2, "b"], [0.2, 3, "c"]], "Cue 3 starts before"),
        ([{"start": 0, "end": 1, "text": "x" * 301}], "too long"),
    ]
    for raw, message in cases:
        with pytest.raises(CueError, match=message):
            checked(raw, 10)


# ---- WebVTT out --------------------------------------------------------------------------


def test_vtt_is_escaped_so_cue_text_cannot_break_out() -> None:
    vtt = to_vtt([Cue(0, 1.5, "Tom & Jerry <b>"), Cue(3661.25, 3662, "a --> b")])
    assert vtt.startswith("WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nTom &amp; Jerry &lt;b&gt;\n")
    assert "01:01:01.250 --> 01:01:02.000\na --&gt; b\n" in vtt
    # What we write reads back the same.
    assert parse(vtt, "vtt", 4000) == [
        Cue(0, 1.5, "Tom & Jerry <b>"),
        Cue(3661.25, 3662.0, "a --> b"),
    ]


# ---- Uploads ------------------------------------------------------------------------------

SRT = """1
00:00:01,000 --> 00:00:02,500
<i>Ẹ káàbọ̀</i>

2
00:00:03,000 --> 00:00:04,000 X1:40
{\\an8}Two
lines

"""


def test_srt_and_vtt_uploads_are_read_without_styling() -> None:
    assert parse(SRT, "srt", 10) == [Cue(1.0, 2.5, "Ẹ káàbọ̀"), Cue(3.0, 4.0, "Two\nlines")]
    vtt = (
        "\ufeffWEBVTT - film\n\nNOTE made by hand\nmore note\n\nSTYLE\n::cue { color: red }\n\n"
        "intro\n00:01.000 --> 00:02.000 align:start\n<v Ada>Hi &amp; bye\n\n"
        "00:00.500 --> 00:00.900\nFirst\n"
    )
    # Sorted by start; voice tags and entities handled; NOTE and STYLE blocks skipped.
    assert parse(vtt, "vtt", 10) == [Cue(0.5, 0.9, "First"), Cue(1.0, 2.0, "Hi & bye")]


def test_upload_encodings() -> None:
    assert decode("\ufeffWEBVTT".encode()) == "WEBVTT"
    assert decode("Àṣẹ".encode("utf-16")) == "Àṣẹ"
    # Older .srt files are often Windows-1252.
    assert decode("Café".encode("cp1252")) == "Café"
    with pytest.raises(CueError, match="2 MB"):
        decode(b"x" * (2 * 1024 * 1024 + 1))


@pytest.mark.parametrize(
    ("text", "kind", "message"),
    [
        ("1\n00:00:01,000 --> 00:00:02,000\nHi\n", "vtt", "starts with WEBVTT"),
        ("nothing here", "srt", "No cues"),
        ("1\n00:00:02,000 --> 00:00:01,000\nHi\n", "srt", "ends before it starts"),
        ("1\n00:00:61,000 --> 00:01:02,000\nHi\n", "srt", "not valid"),
        ("1\n00:20:00,000 --> 00:20:02,000\nHi\n", "srt", "past the end of the film"),
        ("x", "ass", "Upload an .srt or .vtt"),
    ],
)
def test_bad_uploads_say_what_is_wrong(text: str, kind: str, message: str) -> None:
    with pytest.raises(CueError, match=message):
        parse(text, kind, 600)


# ---- The transcript check ---------------------------------------------------------------


def raw(**changes: Any) -> bytes:
    data: dict[str, Any] = {
        "model": "tiny",
        "revision": "d90ca5fe260221311c53c58e660288d3deb8d356",
        "language": "en",
        "language_probability": 0.97,
        "duration": 10.0,
        "segments": [{"start": 0.5, "end": 2.0, "text": " Hi", "words": [[0.5, 1.0, " Hi", 0.9]]}],
    }
    data.update(changes)
    return json.dumps(data).encode()


def test_a_good_transcript_is_read_with_its_engine_and_revision() -> None:
    t = parse_transcript(raw(), 10, "faster-whisper tiny")
    assert t.engine == "faster-whisper tiny@d90ca5fe260221311c53c58e660288d3deb8d356"
    assert t.segments[0].words[0] == Word(0.5, 1.0, " Hi", 0.9)


@pytest.mark.parametrize(
    "changes",
    [
        {"language": "xx"},
        {"revision": "../etc"},
        {"duration": 99},
        {"language_probability": 2},
        {"segments": "nope"},
        {"segments": [{"start": 3, "end": 1, "text": "x", "words": []}]},
        {"segments": [{"start": 0, "end": 1, "text": "x" * 2001, "words": []}]},
        {"segments": [{"start": 0, "end": 1, "text": "x", "words": [[0, 1, "x"]]}]},
        {"segments": [{"start": 0, "end": 1, "text": "x", "words": [[1, 0.5, "x", 1]]}]},
        {"segments": [{"start": float("nan"), "end": 1, "text": "x", "words": []}]},
    ],
)
def test_a_transcript_that_is_wrong_in_any_way_is_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(TranscriptInvalid):
        parse_transcript(raw(**changes), 10, "faster-whisper tiny")
    with pytest.raises(TranscriptInvalid):
        parse_transcript(b"\xff not json", 10, "faster-whisper tiny")


@pytest.mark.parametrize(
    ("tag", "code"),
    [
        ("eng", "en"),
        ("en-GB", "en"),
        ("yor", "yo"),
        ("hau", "ha"),
        ("fre", "fr"),
        ("fra", "fr"),
        ("jav", "jw"),
        # Nigerian Pidgin: English-based, transcribed as English.
        ("pcm", "en"),
        ("und", "auto"),
        (None, "auto"),
        # Whisper has no Igbo: the track is skipped, with a note to upload subtitles.
        ("ibo", None),
    ],
)
def test_audio_languages_map_to_whisper(tag: str | None, code: str | None) -> None:
    assert whisper_language(tag) == code


@pytest.mark.parametrize(
    ("tag", "key"),
    [("yor", "yo"), ("yo-NG", "yo"), ("hau", "ha"), ("pcm", "pcm"), ("eng", "en"), ("", "und")],
)
def test_language_keys(tag: str, key: str) -> None:
    assert language_key(tag) == key


def test_auto_draft_languages_setting() -> None:
    assert make_settings().stt_drafts_off == {"yo", "ha"}
    assert make_settings(stt_auto_draft_off=" YOR , ha,").stt_drafts_off == {"yo", "ha"}
    assert make_settings(stt_auto_draft_off="").stt_drafts_off == frozenset()
    with pytest.raises(ValueError, match="STT_AUTO_DRAFT_OFF"):
        make_settings(stt_auto_draft_off="yo,english")

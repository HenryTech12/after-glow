"""Speech-to-text behind one interface (D-073), so a paid API can replace the default.

The default, `sandbox_whisper`, runs faster-whisper on CPU inside the media sandbox: no network,
a model baked into the image at a pinned revision, the same limits as every other run on
untrusted media. What comes back is checked here before anything is made from it.
"""

import json
import math
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from app.core.config import Settings
from app.integrations.sandbox import Limits, Sandbox, SandboxError
from app.integrations.stt.languages import WHISPER_LANGUAGES, whisper_language

MAX_SEGMENTS = 50_000
MAX_WORDS_PER_SEGMENT = 600
MAX_TEXT = 2_000
# Timings may run a little past the decoded audio (Whisper rounds to its 20 ms frames).
SLACK_SECONDS = 2.0


class TranscriptInvalid(SandboxError):
    """The tool's output was not a transcript we can use."""


@dataclass(frozen=True)
class Word:
    start: float
    end: float
    text: str
    probability: float


@dataclass(frozen=True)
class Segment:
    start: float
    end: float
    text: str
    words: tuple[Word, ...]


@dataclass(frozen=True)
class Transcript:
    language: str
    language_probability: float
    duration: float
    engine: str  # what made it, for the record: "faster-whisper small@<revision>"
    segments: tuple[Segment, ...]


class SpeechToText(Protocol):
    name: str

    def language_for(self, tag: str | None) -> str | None:
        """The engine's code for an audio track's language, "auto" to detect it, None when the
        engine cannot transcribe it."""

    def transcribe(
        self,
        url: str,
        *,
        audio_index: int,
        language: str,
        duration_sec: float,
        max_input_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> Transcript:
        """The speech of one audio track (the n-th of the file at `url`, a short-lived signed
        URL) in `language` ("auto" to detect it); `on_progress` gets the seconds done."""


def _number(value: Any, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise TranscriptInvalid("a timing was not a number")
    f = float(value)
    if not math.isfinite(f) or not low <= f <= high:
        raise TranscriptInvalid("a timing was out of range")
    return f


def _text(value: Any) -> str:
    if not isinstance(value, str) or len(value) > MAX_TEXT:
        raise TranscriptInvalid("a text was missing or too long")
    return value


def parse_transcript(raw: bytes, duration_sec: float, engine: str) -> Transcript:
    """The transcript the sandbox wrote, checked field by field: types, finite timings inside
    the audio, ordered, bounded sizes, a language Whisper has."""
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as err:
        raise TranscriptInvalid("the transcript was not JSON") from err
    if not isinstance(data, dict):
        raise TranscriptInvalid("the transcript was not an object")
    language = data.get("language")
    if not isinstance(language, str) or language not in WHISPER_LANGUAGES:
        raise TranscriptInvalid("the transcript named no known language")
    revision = data.get("revision")
    if not isinstance(revision, str) or not revision.isalnum() or len(revision) > 64:
        raise TranscriptInvalid("the transcript named no model revision")
    limit = duration_sec + SLACK_SECONDS
    duration = _number(data.get("duration"), 0, limit)
    probability = _number(data.get("language_probability"), 0, 1)
    segments = data.get("segments")
    if not isinstance(segments, list) or len(segments) > MAX_SEGMENTS:
        raise TranscriptInvalid("the transcript's segments were missing or too many")
    out = []
    previous = 0.0
    for seg in segments:
        if not isinstance(seg, dict):
            raise TranscriptInvalid("a segment was not an object")
        start, end = _number(seg.get("start"), 0, limit), _number(seg.get("end"), 0, limit)
        if end < start or start + 0.001 < previous - SLACK_SECONDS:
            raise TranscriptInvalid("the segments were out of order")
        previous = start
        words_raw = seg.get("words")
        if not isinstance(words_raw, list) or len(words_raw) > MAX_WORDS_PER_SEGMENT:
            raise TranscriptInvalid("a segment's words were missing or too many")
        words = []
        for w in words_raw:
            if not isinstance(w, list) or len(w) != 4:
                raise TranscriptInvalid("a word was malformed")
            ws, we = _number(w[0], 0, limit), _number(w[1], 0, limit)
            if we < ws:
                raise TranscriptInvalid("a word ended before it started")
            words.append(Word(ws, we, _text(w[2]), _number(w[3], 0, 1)))
        out.append(Segment(start, end, _text(seg.get("text")), tuple(words)))
    return Transcript(
        language=language,
        language_probability=probability,
        duration=duration,
        engine=f"{engine}@{revision}",
        segments=tuple(out),
    )


class SandboxWhisper:
    """faster-whisper in the media sandbox, CPU, int8 (D-073)."""

    name = "sandbox_whisper"

    def __init__(self, settings: Settings, sandbox: Sandbox) -> None:
        self.settings = settings
        self.sandbox = sandbox

    def language_for(self, tag: str | None) -> str | None:
        return whisper_language(tag)

    def limits(self, duration_sec: float) -> Limits:
        s = self.settings
        return Limits(
            seconds=s.sandbox_stt_base_seconds
            + duration_sec * s.sandbox_stt_seconds_per_audio_second * s.sandbox_stt_time_safety,
            memory=f"{s.sandbox_stt_memory_mb}m",
            cpus=str(s.sandbox_stt_cpus),
            pids=256,
            file_bytes=64 * 1024 * 1024,
        )

    def transcribe(
        self,
        url: str,
        *,
        audio_index: int,
        language: str,
        duration_sec: float,
        max_input_bytes: int,
        on_progress: Callable[[float], None] | None = None,
    ) -> Transcript:
        s = self.settings
        scratch = self.sandbox.scratch("stt")
        args = [
            "--model",
            s.stt_model,
            "--language",
            language,
            "--map",
            f"0:a:{audio_index}",
            "--threads",
            str(s.sandbox_stt_cpus),
            "--beam",
            str(s.stt_beam_size),
            "--max-seconds",
            f"{duration_sec + 1:.3f}",
        ]
        try:
            raw = self.sandbox.transcribe(
                url,
                args,
                scratch=scratch,
                limits=self.limits(duration_sec),
                max_input_bytes=max_input_bytes,
                on_progress=on_progress,
            )
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
        return parse_transcript(raw, duration_sec, f"faster-whisper {s.stt_model}")


def speech_to_text(settings: Settings, sandbox: Sandbox) -> SpeechToText:
    if settings.stt_provider == "sandbox_whisper":
        return SandboxWhisper(settings, sandbox)
    raise ValueError(f"unknown STT_PROVIDER {settings.stt_provider}")

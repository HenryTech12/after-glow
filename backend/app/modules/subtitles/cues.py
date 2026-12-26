"""Cues: made from a transcript, checked when edited or uploaded, written as WebVTT (D-073).

Readable subtitles, as broadcasters set them: at most two lines of 42 characters, on screen
for 1 to 7 seconds, a new cue at the end of a sentence or a pause in the speech, never
overlapping the next one.
"""

import re
import unicodedata
from dataclasses import dataclass

from app.integrations.stt import Transcript, Word

MAX_LINE = 42
MAX_LINES = 2
MAX_CUE_SECONDS = 7.0
MIN_CUE_SECONDS = 1.0
PAUSE_SECONDS = 1.2
# A sentence ends a cue once the cue has this much text.
SENTENCE_BREAK_CHARS = 18
GAP = 0.04
MAX_CUES = 20_000
MAX_CUE_TEXT = 300
MAX_UPLOAD_BYTES = 2 * 1024 * 1024
SENTENCE_END = (".", "?", "!", "…")


class CueError(ValueError):
    """Cues that cannot be used, with a message for the person who sent them."""


@dataclass(frozen=True)
class Cue:
    start: float
    end: float
    text: str

    def as_list(self) -> list[float | str]:
        return [self.start, self.end, self.text]


def clean(text: str) -> str:
    """One cue's text: printable characters only, single spaces, at most a few lines."""
    text = unicodedata.normalize("NFC", text)
    text = "".join(c for c in text if c in "\n" or unicodedata.category(c)[0] != "C")
    lines = [" ".join(line.split()) for line in text.split("\n")]
    return "\n".join(line for line in lines if line)


def wrap(text: str) -> str:
    """At most two lines, broken at the space nearest the middle (after punctuation if one is
    close), the first line no longer than MAX_LINE when it can be."""
    text = " ".join(text.split())
    if len(text) <= MAX_LINE:
        return text
    spaces = [i for i, c in enumerate(text) if c == " "]
    if not spaces:
        return text

    def cost(i: int) -> float:
        first, second = i, len(text) - i - 1
        over = max(0, first - MAX_LINE) + max(0, second - MAX_LINE)
        after_punctuation = text[i - 1] in ",.;:?!" if i else False
        return over * 10 + abs(first - second) - (6 if after_punctuation else 0)

    best = min(spaces, key=cost)
    return text[:best] + "\n" + text[best + 1 :]


def _rounded(value: float) -> float:
    return round(value, 3)


def from_transcript(transcript: Transcript) -> list[Cue]:
    """Cues from the words' timings: a cue ends at a sentence, a pause, two full lines or
    seven seconds, whichever comes first."""
    groups: list[list[Word]] = []
    for segment in transcript.segments:
        words = [w for w in segment.words if w.text.strip()]
        if not words:
            if clean(segment.text):
                groups.append([Word(segment.start, segment.end, segment.text, 1.0)])
            continue
        current: list[Word] = []
        for w in words:
            if current:
                text = "".join(x.text for x in current).strip()
                candidate = (text + w.text).strip()
                if (
                    len(candidate) > MAX_LINE * MAX_LINES
                    or w.end - current[0].start > MAX_CUE_SECONDS
                    or w.start - current[-1].end > PAUSE_SECONDS
                    or (text.endswith(SENTENCE_END) and len(text) >= SENTENCE_BREAK_CHARS)
                ):
                    groups.append(current)
                    current = []
            current.append(w)
        if current:
            groups.append(current)
    cues = []
    for g in groups:
        text = wrap(clean("".join(w.text for w in g)))
        if text:
            cues.append(Cue(g[0].start, max(g[-1].end, g[0].start + 0.2), text))
    return _paced(cues)


def _paced(cues: list[Cue]) -> list[Cue]:
    """Each cue on screen at least MIN_CUE_SECONDS where the next one leaves room, and never
    over the next one."""
    out = []
    for i, c in enumerate(cues):
        nxt = cues[i + 1].start if i + 1 < len(cues) else None
        end = max(c.end, c.start + MIN_CUE_SECONDS)
        if nxt is not None:
            end = min(end, max(c.end, nxt - GAP))
            end = min(end, nxt)
        out.append(Cue(_rounded(c.start), _rounded(max(end, c.start + 0.1)), c.text))
    return out


def checked(raw: object, duration_sec: float) -> list[Cue]:
    """Cues sent by Studio, as [{start, end, text}] or [[start, end, text]]: numbers in range,
    text present and not too long, in order of start. Messages name the cue."""
    if not isinstance(raw, list):
        raise CueError("Send the cues as a list.")
    if len(raw) > MAX_CUES:
        raise CueError(f"At most {MAX_CUES} cues.")
    cues: list[Cue] = []
    limit = duration_sec + 1
    for i, item in enumerate(raw, start=1):
        if isinstance(item, dict):
            start, end, text = item.get("start"), item.get("end"), item.get("text")
        elif isinstance(item, list) and len(item) == 3:
            start, end, text = item
        else:
            raise CueError(f"Cue {i} is not a cue.")
        if (
            isinstance(start, bool)
            or isinstance(end, bool)
            or not isinstance(start, int | float)
            or not isinstance(end, int | float)
        ):
            raise CueError(f"Cue {i} needs a start and an end in seconds.")
        if not 0 <= start < end:
            raise CueError(f"Cue {i} needs an end after its start.")
        if end > limit:
            raise CueError(f"Cue {i} ends after the film does.")
        if not isinstance(text, str) or not clean(text):
            raise CueError(f"Cue {i} needs text.")
        body = clean(text)
        if len(body) > MAX_CUE_TEXT or body.count("\n") >= 3:
            raise CueError(f"Cue {i} is too long: keep it to three short lines.")
        if cues and start < cues[-1].start:
            raise CueError(f"Cue {i} starts before the one above it.")
        cues.append(Cue(_rounded(float(start)), _rounded(float(end)), body))
    return cues


def _timestamp(seconds: float) -> str:
    ms = round(seconds * 1000)
    h, rest = divmod(ms, 3_600_000)
    m, rest = divmod(rest, 60_000)
    s, ms = divmod(rest, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def _escape(text: str) -> str:
    # The three characters WebVTT cue text must not hold raw; "-->" cannot survive this.
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def to_vtt(cues: list[Cue]) -> str:
    blocks = ["WEBVTT"]
    for c in cues:
        blocks.append(f"{_timestamp(c.start)} --> {_timestamp(c.end)}\n{_escape(c.text)}")
    return "\n\n".join(blocks) + "\n"


# ---- Uploads (.srt, .vtt) ----------------------------------------------------------------------

_TIME = r"(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})"
_TIMING = re.compile(rf"^\s*{_TIME}\s*-->\s*{_TIME}(?:\s+.*)?$")
_TAG = re.compile(r"<[^>]{0,200}>|\{\\[^}]{0,200}\}")
_ENTITIES = {"&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&lrm;": "", "&rlm;": ""}


def decode(data: bytes) -> str:
    """An uploaded file's text: UTF-8 (with or without BOM) or UTF-16 with a BOM, else
    Windows-1252, which older .srt files use."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise CueError("Subtitle files can be at most 2 MB.")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _seconds(groups: tuple[str | None, ...]) -> float:
    h, m, s, frac = groups
    if int(m or 0) > 59 or int(s or 0) > 59:
        raise ValueError("bad time")
    return (
        int(h or 0) * 3600
        + int(m or 0) * 60
        + int(s or 0)
        + int((frac or "0").ljust(3, "0")) / 1000
    )


def _plain(text: str) -> str:
    text = _TAG.sub("", text)
    for k, v in _ENTITIES.items():
        text = text.replace(k, v)
    return clean(text)


def parse(text: str, kind: str, duration_sec: float) -> list[Cue]:
    """Cues from an .srt or .vtt file: timings and plain text (styling, positions and notes
    are dropped), sorted by start. Messages name the line that is wrong."""
    if kind not in ("srt", "vtt"):
        raise CueError("Upload an .srt or .vtt file.")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if kind == "vtt" and (not lines or not lines[0].lstrip("\ufeff").startswith("WEBVTT")):
        raise CueError("A .vtt file starts with WEBVTT.")
    cues: list[Cue] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        match = _TIMING.match(line)
        if not match:
            if kind == "vtt" and line.startswith(("NOTE", "STYLE", "REGION")):
                while i < len(lines) and lines[i].strip():
                    i += 1
            i += 1
            continue
        try:
            start, end = _seconds(match.groups()[:4]), _seconds(match.groups()[4:])
        except ValueError as err:
            raise CueError(f"Line {i + 1}: that time is not valid.") from err
        body = []
        i += 1
        while i < len(lines) and lines[i].strip():
            if _TIMING.match(lines[i]):
                break
            body.append(lines[i])
            i += 1
        if end <= start:
            raise CueError(f"Line {i}: the cue ends before it starts.")
        plain = _plain("\n".join(body))
        if plain:
            cues.append(Cue(_rounded(start), _rounded(end), plain[:MAX_CUE_TEXT]))
        if len(cues) > MAX_CUES:
            raise CueError(f"At most {MAX_CUES} cues.")
    if not cues:
        raise CueError("No cues were found in that file.")
    cues.sort(key=lambda c: (c.start, c.end))
    if cues[-1].start > duration_sec + 1:
        raise CueError("These subtitles run past the end of the film: are they for this cut?")
    return cues

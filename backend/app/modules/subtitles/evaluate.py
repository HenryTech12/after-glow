"""How well speech-to-text hears our languages: word error rate per language for each model
baked into the sandbox image (D-073, D-074).

A set is a folder with `manifest.tsv` (header `file<TAB>language<TAB>reference`, then one clip
per line; more columns, such as source and licence, are kept but not read) and the audio files
it names. Each clip goes through exactly the path ingest uses: into private storage, probed in
the sandbox, then transcribed by `SandboxWhisper` with the clip's language tag mapped the way an
audio track's is (Pidgin as English; Igbo not supported).

WER = (substitutions + deletions + insertions) / reference words, over all of a language's
clips together, after the same normalisation of both sides: Unicode NFC, case folded,
punctuation dropped, spaces collapsed. "Without diacritics" also drops combining marks, so a
Yorùbá word heard with the wrong or missing tone marks counts as right there and wrong in WER.
"""

import csv
import secrets
import sys
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from app.core.config import Settings
from app.integrations.sandbox import Sandbox, SandboxError
from app.integrations.storage import Storage
from app.integrations.stt import SandboxWhisper
from app.integrations.stt.languages import whisper_language

AUDIO_TYPES = {
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".webm": "audio/webm",
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
}
MAX_CLIP_BYTES = 512 * 1024 * 1024


class ManifestError(ValueError):
    """The set cannot be read; the message says which line and why."""


@dataclass(frozen=True)
class Clip:
    path: Path
    language: str
    reference: str


def normalise(text: str, *, diacritics: bool = True) -> list[str]:
    """Words to compare: NFC, case folded, punctuation and symbols as spaces; with
    `diacritics=False` also without combining marks (tone marks, under-dots)."""
    text = unicodedata.normalize("NFC", text).casefold()
    if not diacritics:
        text = "".join(
            c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn"
        )
    kept = "".join(
        " " if unicodedata.category(c)[0] in "PSZC" and c != "'" else c for c in text
    ).replace("'", "")
    return kept.split()


def word_errors(reference: list[str], hypothesis: list[str]) -> int:
    """Edit distance in words: the fewest substitutions, deletions and insertions."""
    previous = list(range(len(hypothesis) + 1))
    for i, ref in enumerate(reference, 1):
        current = [i]
        for j, hyp in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ref != hyp)))
        previous = current
    return previous[-1]


def load_manifest(folder: Path) -> list[Clip]:
    manifest = folder / "manifest.tsv"
    if not manifest.is_file():
        raise ManifestError(f"{manifest} does not exist")
    clips: list[Clip] = []
    with manifest.open(encoding="utf-8", newline="") as f:
        rows = csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE)
        missing = {"file", "language", "reference"} - set(rows.fieldnames or [])
        if missing:
            raise ManifestError(f"manifest.tsv needs the columns {', '.join(sorted(missing))}")
        for line, row in enumerate(rows, 2):
            name, language = (row["file"] or "").strip(), (row["language"] or "").strip()
            reference = (row["reference"] or "").strip()
            path = (folder / name).resolve()
            if not name or folder.resolve() not in path.parents:
                raise ManifestError(f"line {line}: the file must be inside {folder}")
            if not path.is_file():
                raise ManifestError(f"line {line}: {name} does not exist")
            if path.suffix.lower() not in AUDIO_TYPES:
                raise ManifestError(f"line {line}: {name} is not an audio or video file we read")
            if not language or not reference:
                raise ManifestError(f"line {line}: language and reference are needed")
            clips.append(Clip(path=path, language=language, reference=reference))
    if not clips:
        raise ManifestError("manifest.tsv lists no clips")
    return clips


@dataclass
class Tally:
    clips: int = 0
    failed: int = 0
    reference_words: int = 0
    errors: int = 0
    errors_plain: int = 0
    audio_seconds: float = 0.0
    run_seconds: float = 0.0
    detected: dict[str, int] = field(default_factory=dict)
    worst: list[dict[str, object]] = field(default_factory=list)

    def line(self) -> dict[str, object]:
        words = self.reference_words
        return {
            "clips": self.clips,
            "failed": self.failed,
            "reference_words": words,
            "wer": round(self.errors / words, 4) if words else None,
            "wer_without_diacritics": round(self.errors_plain / words, 4) if words else None,
            "seconds_per_audio_second": (
                round(self.run_seconds / self.audio_seconds, 3) if self.audio_seconds else None
            ),
            "detected_languages": dict(sorted(self.detected.items())),
            "worst": sorted(self.worst, key=lambda w: -float(str(w["wer"])))[:3],
        }


Transcriber = Callable[[str, Clip, str, float], tuple[str, str]]


def evaluate(
    clips: list[Clip],
    models: list[dict[str, str]],
    transcribe: Transcriber,
    duration_of: Callable[[Clip], float],
    log: Callable[[str], None] = lambda _m: None,
) -> dict[str, object]:
    """WER per model and language. `transcribe(model, clip, whisper_language, duration)` gives
    the text heard and the language it was heard in; it is the sandbox in use and a stand-in in
    tests."""
    by_model: dict[str, dict[str, object]] = {}
    unsupported = sorted({c.language for c in clips if whisper_language(c.language) is None})
    durations = {c.path: duration_of(c) for c in clips}
    for model in models:
        tallies: dict[str, Tally] = {}
        for clip in clips:
            language = whisper_language(clip.language)
            if language is None:
                continue
            tally = tallies.setdefault(clip.language, Tally())
            tally.clips += 1
            reference = normalise(clip.reference)
            started = time.monotonic()
            try:
                heard, detected = transcribe(model["model"], clip, language, durations[clip.path])
                tally.detected[detected] = tally.detected.get(detected, 0) + 1
            except SandboxError as err:
                tally.failed += 1
                log(f"{model['model']} {clip.path.name}: {err}")
                heard = ""
            tally.run_seconds += time.monotonic() - started
            tally.audio_seconds += durations[clip.path]
            hypothesis = normalise(heard)
            errors = word_errors(reference, hypothesis)
            tally.reference_words += len(reference)
            tally.errors += errors
            tally.errors_plain += word_errors(
                normalise(clip.reference, diacritics=False), normalise(heard, diacritics=False)
            )
            tally.worst.append(
                {
                    "file": clip.path.name,
                    "wer": round(errors / max(1, len(reference)), 3),
                    "heard": heard.strip()[:200],
                }
            )
            log(f"{model['model']} {clip.language} {clip.path.name}: {errors}/{len(reference)}")
        by_model[model["model"]] = {
            "revision": model["revision"],
            "languages": {lang: t.line() for lang, t in sorted(tallies.items())},
        }
    return {"clips": len(clips), "unsupported_languages": unsupported, "models": by_model}


def _progress(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def run(folder: Path, settings: Settings, only: list[str] | None = None) -> dict[str, object]:
    """Evaluates the set in `folder` with every model in the sandbox image (or those named)."""
    clips = load_manifest(folder)
    sandbox, storage = Sandbox(settings), Storage(settings)
    installed = sandbox.stt_models()
    models = [m for m in installed if not only or m["model"] in only]
    if only and len(models) != len(set(only)):
        have = ", ".join(m["model"] for m in installed) or "none"
        raise ManifestError(f"the image has the models {have}")
    if not models:
        raise ManifestError("the sandbox image has no speech-to-text model")
    run_id = f"stt-eval-{time.strftime('%Y%m%dT%H%M%S')}-{secrets.token_hex(3)}"
    keys: dict[Path, str] = {}
    try:
        for i, clip in enumerate(clips):
            key = f"checks/{run_id}/{i:04d}{clip.path.suffix.lower()}"
            if clip.path.stat().st_size > MAX_CLIP_BYTES:
                raise ManifestError(f"{clip.path.name} is over {MAX_CLIP_BYTES} bytes")
            storage.put_source(key, clip.path, AUDIO_TYPES[clip.path.suffix.lower()])
            keys[clip.path] = key

        def duration_of(clip: Clip) -> float:
            probe = sandbox.probe(storage.read_url(keys[clip.path], 600))
            return float(probe.get("format", {}).get("duration") or 0)

        def transcribe(model: str, clip: Clip, language: str, duration: float) -> tuple[str, str]:
            engine = SandboxWhisper(settings.model_copy(update={"stt_model": model}), sandbox)
            transcript = engine.transcribe(
                storage.read_url(keys[clip.path], 3600),
                audio_index=0,
                language=language,
                duration_sec=duration,
                max_input_bytes=clip.path.stat().st_size + 1024 * 1024,
            )
            return " ".join(s.text for s in transcript.segments), transcript.language

        return evaluate(clips, models, transcribe, duration_of, log=_progress)
    finally:
        for key in keys.values():
            storage.delete(key)


def format_report(report: dict[str, object]) -> str:
    lines = [f"{report['clips']} clips"]
    unsupported = report["unsupported_languages"]
    if unsupported:
        assert isinstance(unsupported, list)
        lines.append(f"Not supported by Whisper (not scored): {', '.join(unsupported)}")
    models = report["models"]
    assert isinstance(models, dict)
    for name, result in models.items():
        lines.append(f"\n{name} @ {result['revision'][:12]}")
        header = f"{'language':<10}{'clips':>6}{'words':>7}{'WER':>8}{'no diac.':>10}{'s/s':>7}"
        lines.append(f"  {header}  heard as")
        for language, line in result["languages"].items():
            wer, plain = line["wer"], line["wer_without_diacritics"]
            rtf = line["seconds_per_audio_second"]
            detected = ", ".join(f"{k} {v}" for k, v in line["detected_languages"].items())
            lines.append(
                f"  {language:<10}{line['clips']:>6}{line['reference_words']:>7}"
                f"{'' if wer is None else f'{wer:.1%}':>8}"
                f"{'' if plain is None else f'{plain:.1%}':>10}"
                f"{'' if rtf is None else f'{rtf:.2f}':>7}  {detected}"
                + (f"  ({line['failed']} failed)" if line["failed"] else "")
            )
    return "\n".join(lines)

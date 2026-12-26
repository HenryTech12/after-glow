"""The STT evaluation's scoring (D-074): normalisation, word errors, the manifest, per-language
totals. The sandbox run itself is the one ingest uses (test_subtitles_pipeline.py)."""

from pathlib import Path

import pytest

from app.integrations.sandbox import SandboxError
from app.modules.subtitles.evaluate import (
    Clip,
    ManifestError,
    evaluate,
    format_report,
    load_manifest,
    normalise,
    word_errors,
)


def test_normalise_folds_case_and_punctuation_and_keeps_tone_marks() -> None:
    assert normalise("Ẹ  káàbọ̀, ọ̀rẹ́ mi!") == ["ẹ", "káàbọ̀", "ọ̀rẹ́", "mi"]
    assert normalise("Ẹ káàbọ̀, ọ̀rẹ́ mi!", diacritics=False) == ["e", "kaabo", "ore", "mi"]
    # Decomposed and composed forms compare equal.
    assert normalise("Cafe\u0301") == normalise("Café")
    assert normalise("It's — 3.5 km") == ["its", "3", "5", "km"]


def test_word_errors_counts_substitutions_deletions_and_insertions() -> None:
    ref = ["the", "lantern", "stays", "lit"]
    assert word_errors(ref, ref) == 0
    assert word_errors(ref, ["the", "lantern", "stay", "lit"]) == 1
    assert word_errors(ref, ["the", "lantern", "lit"]) == 1
    assert word_errors(ref, ["oh", "the", "lantern", "stays", "lit"]) == 1
    assert word_errors(ref, []) == 4
    assert word_errors([], ["noise"]) == 1


def write_set(folder: Path, lines: list[str]) -> Path:
    folder.mkdir(exist_ok=True)
    for name in ("a.wav", "b.wav", "c.wav"):
        (folder / name).write_bytes(b"RIFF")
    (folder / "manifest.tsv").write_text(
        "file\tlanguage\treference\tlicence\n" + "\n".join(lines) + "\n", encoding="utf-8"
    )
    return folder


def test_manifest_is_checked(tmp_path: Path) -> None:
    folder = write_set(tmp_path / "set", ["a.wav\ten\tHello there\tCC0", "b.wav\tyo\tẸ káàbọ̀\tCC0"])
    clips = load_manifest(folder)
    assert [(c.path.name, c.language, c.reference) for c in clips] == [
        ("a.wav", "en", "Hello there"),
        ("b.wav", "yo", "Ẹ káàbọ̀"),
    ]
    for bad, message in [
        (["../a.wav\ten\tx\tCC0"], "must be inside"),
        (["zz.wav\ten\tx\tCC0"], "does not exist"),
        (["a.wav\t\tx\tCC0"], "language and reference"),
        ([], "no clips"),
    ]:
        write_set(folder, bad)
        with pytest.raises(ManifestError, match=message):
            load_manifest(folder)
    (folder / "manifest.tsv").write_text("file\treference\na.wav\tx\n", encoding="utf-8")
    with pytest.raises(ManifestError, match="language"):
        load_manifest(folder)


def test_evaluate_scores_each_model_and_language(tmp_path: Path) -> None:
    clips = [
        Clip(tmp_path / "a.wav", "en", "the lantern stays lit"),
        Clip(tmp_path / "b.wav", "en", "nobody leaves the island"),
        Clip(tmp_path / "c.wav", "yo", "ẹ káàbọ̀ ọ̀rẹ́ mi"),
        Clip(tmp_path / "d.wav", "ig", "nnọọ"),  # Whisper has no Igbo: listed, not scored
        Clip(tmp_path / "e.wav", "pcm", "how far my guy"),  # Pidgin goes in as English
    ]
    heard = {
        "tiny": {
            "a.wav": "The lantern stay lit.",
            "b.wav": "nobody leaves the island",
            "c.wav": "e kaabo ore mi",
            "e.wav": "how far my guy",
        },
        "small": {
            "a.wav": "the lantern stays lit",
            "b.wav": "nobody leaves the island",
            "c.wav": "ẹ káàbọ̀ ọ̀rẹ́ mi",
        },
    }
    asked: list[tuple[str, str, str]] = []

    def transcribe(model: str, clip: Clip, language: str, _duration: float) -> tuple[str, str]:
        asked.append((model, clip.path.name, language))
        if clip.path.name not in heard[model]:
            raise SandboxError("Speech-to-text ran out of memory")
        return heard[model][clip.path.name], language

    report = evaluate(
        clips,
        [{"model": "tiny", "revision": "d90ca5fe"}, {"model": "small", "revision": "536b0662"}],
        transcribe,
        lambda _c: 10.0,
    )
    assert report["unsupported_languages"] == ["ig"]
    assert ("tiny", "e.wav", "en") in asked
    assert not any(name == "d.wav" for _m, name, _l in asked)
    models = report["models"]
    assert isinstance(models, dict)
    tiny = models["tiny"]["languages"]
    assert tiny["en"]["clips"] == 2
    assert tiny["en"]["reference_words"] == 8
    assert tiny["en"]["wer"] == pytest.approx(1 / 8, abs=1e-4)
    # Yorùbá heard without its tone marks: 3 of 4 words wrong in WER ("mi" has none), all
    # right without diacritics.
    assert tiny["yo"]["wer"] == 0.75
    assert tiny["yo"]["wer_without_diacritics"] == 0.0
    assert tiny["pcm"]["wer"] == 0.0
    small = models["small"]["languages"]
    assert small["yo"]["wer"] == 0.0
    # A failed run scores as nothing heard, and says so.
    assert small["pcm"]["failed"] == 1
    assert small["pcm"]["wer"] == 1.0
    text = format_report(report)
    assert "Not supported by Whisper (not scored): ig" in text
    assert "small @ 536b0662" in text
    assert "(1 failed)" in text

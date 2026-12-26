"""A small public evaluation set from FLEURS (D-074), until the owner's own clips arrive.

FLEURS (Conneau et al., 2022; google/fleurs on Hugging Face) is read speech of Wikipedia
sentences in 102 languages, licensed CC BY 4.0: free to use with attribution, recorded in the
set's CREDITS.md. It is not public domain; no public-domain speech with exact transcripts in
Yorùbá, Hausa or Igbo was reachable. Each language's dev audio is a large tar.gz; it is read as
a stream and closed once enough clips are out, so only a few MB are downloaded. The dataset is
pinned to one revision, and the clips and manifest it gives are the same every time.
"""

import csv
import io
import tarfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx

REPOSITORY = "google/fleurs"
REVISION = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
BASE = f"https://huggingface.co/datasets/{REPOSITORY}/resolve/{REVISION}/data"
# Our language tags (as audio tracks carry them) and FLEURS's configurations.
CONFIGS = {"en": "en_us", "yo": "yo_ng", "ha": "ha_ng", "ig": "ig_ng"}
MAX_CLIP_BYTES = 4 * 1024 * 1024

CREDITS = f"""# Credits

Audio and transcripts: FLEURS, google/fleurs on Hugging Face, revision {REVISION}.
Conneau, A. et al. (2022). FLEURS: Few-shot Learning Evaluation of Universal Representations of
Speech. arXiv:2205.12446. Licence: Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/. Clips are copied unchanged.
"""


def _references(client: httpx.Client, config: str) -> dict[str, str]:
    """file name -> raw transcription (with its casing and punctuation)."""
    response = client.get(f"{BASE}/{config}/dev.tsv")
    response.raise_for_status()
    out: dict[str, str] = {}
    for row in csv.reader(io.StringIO(response.text), delimiter="\t", quoting=csv.QUOTE_NONE):
        if len(row) >= 3:
            out[row[1]] = " ".join(row[2].split())
    return out


def _clips(
    client: httpx.Client, config: str, wanted: int, references: dict[str, str]
) -> Iterator[tuple[str, bytes]]:
    """The first `wanted` dev clips, one per sentence, read from the streamed archive."""
    seen_sentences: set[str] = set()
    with client.stream("GET", f"{BASE}/{config}/audio/dev.tar.gz") as response:
        response.raise_for_status()
        stream = _Reader(response.iter_bytes())
        with tarfile.open(fileobj=stream, mode="r|gz") as archive:
            for member in archive:
                name = Path(member.name).name
                if not member.isfile() or not name.endswith(".wav") or name not in references:
                    continue
                if member.size > MAX_CLIP_BYTES or references[name] in seen_sentences:
                    continue
                data = archive.extractfile(member)
                if data is None:
                    continue
                seen_sentences.add(references[name])
                yield name, data.read()
                if len(seen_sentences) >= wanted:
                    return


class _Reader(io.RawIOBase):
    """A file over an iterator of byte chunks, for tarfile's stream mode."""

    def __init__(self, chunks: Iterator[bytes]) -> None:
        self._chunks = iter(chunks)
        self._buffer = b""

    def readable(self) -> bool:
        return True

    def readinto(self, target: Any) -> int:
        while not self._buffer:
            try:
                self._buffer = next(self._chunks)
            except StopIteration:
                return 0
        n = min(len(target), len(self._buffer))
        target[:n] = self._buffer[:n]
        self._buffer = self._buffer[n:]
        return n


def fetch(folder: Path, per_language: int = 10, languages: list[str] | None = None) -> int:
    """Writes `per_language` clips per language, manifest.tsv and CREDITS.md into `folder`;
    returns the number of clips."""
    chosen = languages or list(CONFIGS)
    unknown = [lang for lang in chosen if lang not in CONFIGS]
    if unknown:
        raise ValueError(f"no FLEURS set here for {', '.join(unknown)}; have {', '.join(CONFIGS)}")
    folder.mkdir(parents=True, exist_ok=True)
    rows: list[list[str]] = []
    with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(60.0, connect=15.0)) as client:
        for language in chosen:
            config = CONFIGS[language]
            references = _references(client, config)
            for name, audio in _clips(client, config, per_language, references):
                path = folder / f"{language}-{name}"
                path.write_bytes(audio)
                rows.append(
                    [path.name, language, references[name], f"FLEURS {config} dev", "CC BY 4.0"]
                )
    with (folder / "manifest.tsv").open("w", encoding="utf-8", newline="") as f:
        # References hold no tabs or line breaks (they are joined on single spaces).
        for row in [["file", "language", "reference", "source", "licence"], *rows]:
            f.write("\t".join(row) + "\n")
    (folder / "CREDITS.md").write_text(CREDITS, encoding="utf-8")
    return len(rows)

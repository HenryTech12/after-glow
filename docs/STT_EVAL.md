# Speech-to-text evaluation (D-074)

`python -m app.cli stt-eval FOLDER [--model SIZE] [--json]` reports the word error rate (WER) per language for each faster-whisper model baked into the sandbox image (D-073). Each clip takes the ingest path: private storage, a probe in the sandbox, then `SandboxWhisper` with the clip's language tag mapped the way an audio track's is (Pidgin as English, Igbo not supported).

## A set

A folder with `manifest.tsv` and the audio files it names:

```
file	language	reference	source	licence
clip-001.wav	yo	Ọmọ náà lọ sí ọjà.	Recorded for Afterglow, consent form 12	owner
```

`file`, `language` (BCP 47: `en`, `yo`, `ha`, `ig`, `pcm`, …) and `reference` are read. Other columns, such as source and licence, are kept with the clips but not read. Formats: wav, flac, mp3, m4a, ogg/opus, webm, mp4, mkv.

When the owner supplies real clips (film dialogue with reference transcripts), put them in a folder like this and run the same command. Nothing else changes.

## Scoring

WER = (substitutions + deletions + insertions) / reference words, over all of a language's clips together. Both sides get the same normalisation first: Unicode NFC, case folded, punctuation dropped, spaces collapsed. "Without diacritics" also drops combining marks. A Yorùbá word heard with wrong or missing tone marks therefore counts as right there and wrong in WER. A WER above 1.0 means the model produced more wrong words than the reference holds, which is typical of hallucinated repeats.

## Interim set: FLEURS (public, CC BY 4.0)

No public-domain speech with a clear licence was found for Yorùbá, Hausa or Igbo. The interim set is therefore [FLEURS](https://huggingface.co/datasets/google/fleurs) (Conneau et al. 2022), licensed **CC BY 4.0**, pinned to revision `70bb2e84…` (`app/modules/subtitles/fleurs.py`). `python -m app.cli stt-eval-sample FOLDER [--per-language N] [--language L]` downloads N test clips per language (en_us, yo_ng, ha_ng, ig_ng) from that revision and writes `manifest.tsv` with the source and licence columns. FLEURS is read speech (Wikipedia sentences), not film dialogue: expect real clips to score worse (music, effects, overlapping speakers).

## Results (2026-12-26)

10 FLEURS test clips per language. Models `tiny`, `base` and `small` at the revisions in `infra/sandbox/whisper-models.lock`, int8 on 4 CPUs (Xeon 2.1 GHz), same sandbox limits as ingest.

| Model | Language | Clips | WER | WER without diacritics | Seconds per audio second |
| --- | --- | --- | --- | --- | --- |
| tiny | English | 10 | 0.199 | 0.199 | 0.30 |
| tiny | Hausa | 10 | 0.965 | 0.965 | 0.28 |
| tiny | Yorùbá | 10 | 1.098 | 1.028 | 0.62 |
| base | English | 10 | 0.108 | 0.108 | 0.35 |
| base | Hausa | 10 | 1.030 | 1.030 | 0.70 |
| base | Yorùbá | 10 | 1.084 | 1.014 | 0.43 |
| small | English | 10 | 0.114 | 0.114 | 0.56 |
| small | Hausa | 10 | 0.850 | 0.850 | 0.50 |
| small | Yorùbá | 10 | 1.523 | 1.491 | 4.08 |
| any | Igbo | 10 | not scored | | Whisper has no Igbo; tracks are skipped (D-073) |

How to read these numbers:

- English is usable from `base` up (about 1 word in 9 wrong). That is good enough for a draft an editor corrects.
- Hausa and Yorùbá are not usable with these sizes: most words are wrong. With `small`, Yorùbá falls into repeat loops (WER over 1.5, and 4 s of work per second of audio). Auto drafts in these languages need heavy editing at best. The Studio review step (D-073) keeps them away from viewers until a person approves them.
- Not measured: `medium` (in the lock file, not in this image) and larger sizes, at several times the CPU. Build an image with them (`WHISPER_MODELS`) and measure with this command before changing `STT_MODEL`.

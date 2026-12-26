# Third-party components

> Engineering notes, not legal advice. **A lawyer must review this file before any public release** (native spec §1.7).

## libVLC (Android native player)

| Field | Value |
| --- | --- |
| Package | `org.videolan.android:libvlc-all` |
| Pinned version | **3.7.8**, the newest stable on Maven Central as of 2026-12-21 (4.0.0 is only in `eap` previews) |
| Declared licence | LGPL-2.1 (POM `<license>`); libVLC core source is LGPL-2.1-or-later (`COPYING.LIB`) |
| Upstream source | `videolan/vlc` branch `3.0.x`; the Android bindings are in `videolan/vlc-android` / libvlcjni |
| Status | **Not yet added to any build.** No Android project exists yet. |
| Modification | None planned. If one is ever needed, the patched source must be published under the LGPL. |

### Shipped native libraries (uncompressed / gzip-9 estimate of download)
| ABI | `libvlc.so` | `libc++_shared.so` | `libvlcjni.so` | Compressed total |
| --- | --- | --- | --- | --- |
| arm64-v8a | 45.9 MB | 9.3 MB | 0.10 MB | ≈ 22 MB |
| armeabi-v7a | 39.8 MB | 0.55 MB | 0.08 MB | ≈ 19 MB |
| x86_64 | 54.4 MB | 9.0 MB | 0.10 MB | ≈ 24 MB |
| x86 | 49.8 MB | 0.93 MB | 0.12 MB | ≈ 20 MB |

The whole AAR is 92.6 MB. An App Bundle with ABI splits delivers one row per device, so roughly 19–22 MB of native code on phones before app code. Real per-ABI download sizes will be measured from the AAB in Android step 2.

### Licence finding that needs a decision (blocking for release, not for development)
`libvlc-all` links all of its plugins statically into one `libvlc.so`. Its strings show components whose upstream licences are **GPL, not LGPL**:

| Component | Evidence in `arm64-v8a/libvlc.so` | Upstream licence |
| --- | --- | --- |
| x264 (H.264 encoder) | `encoder (x264)`, `x264 - core` | GPL-2.0-or-later |
| libdvdnav / libdvdread | `DVDnav Input`, `dvdnav_open`, `DVDRead Input` | GPL-2.0-or-later |
| libzvbi (teletext) | `VBI and Teletext decoder`, `libzvbi`, `vbi_decoder_new` | GPL-2.0-or-later (mostly) |
| libpostproc (FFmpeg post-processing) | `Video post processing filter`, `pp_postprocess` | GPL-2.0-or-later |

Not found: a52, faad2, libmpeg2. These checks are string-based and indicative, not a full audit.

**Consequence if confirmed:** a proprietary app shipping this `libvlc.so` would be distributing a GPL-covered combined work, so the native spec's premise (§1.1, "LGPL allows a proprietary app that links it") would **not** hold for `libvlc-all` as published.

**Options for the owner and lawyer:**
1. Build an LGPL-only libVLC from **unmodified** VLC 3.0.x source with GPL contribs and modules disabled. This is configuration, not patching. Afterglow needs none of x264 (we never encode on device), DVD, teletext or post-processing. Publish the build script and record the exact source revision here.
2. Use another official VideoLAN artifact, if one exists, that excludes GPL components. Not found on Maven Central in this check.
3. Accept GPL for the Android app. This is almost certainly incompatible with a proprietary product.

Default until decided: development may continue against `libvlc-all:3.7.8`, but **no Android build is distributed outside the team** until this is resolved (see DECISIONS D-019).

### Compliance items for the app (native spec §1.4–1.6)
- "Open-source licences" screen with the libVLC LGPL text, copyright, and a link or written offer for the exact source used
- Ship the library unmodified and document its source
- No VLC name, cone icon or VLC UI anywhere outside the licences/about screen

## Web and backend dependencies
Listed in `frontend/package.json` and `backend/pyproject.toml`; CI runs `pnpm audit` and `pip-audit`. A full licence inventory is part of hardening (Increment 18).

## Evaluation data: FLEURS (speech-to-text evaluation only, D-074)
| Field | Value |
| --- | --- |
| Dataset | `google/fleurs` on Hugging Face, revision pinned in `backend/app/modules/subtitles/fleurs.py` |
| Licence | CC BY 4.0 (attribution: Conneau et al., "FLEURS: Few-shot Learning Evaluation of Universal Representations of Speech", 2022) |
| Use | Downloaded on demand by `app.cli stt-eval-sample` to measure word error rate. Never committed, never shipped to users, never used for training |

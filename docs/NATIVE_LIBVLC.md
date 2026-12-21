# AFTERGLOW — Native Player Layer on libVLC (Prompt for Claude Code)

> Use this **together with** `AFTERGLOW_CLAUDE_CODE_PROMPT_v2.md` (the master spec). That file stays the source of truth for features, design, backend, rules and the web/PWA. This file adds **native apps whose playback core is libVLC**, the engine of VLC.
> The VLC source (`vlc-master.zip`) is provided as a **read-only reference** for libVLC's API and module options. Do not fork it into Afterglow, and do not commit it to the Afterglow repository.

---

## 0. Goal

Build Afterglow's **native apps** with **libVLC as the media engine**, so playback "plays everything, runs everywhere": hardware decoding on cheap Android phones, robust adaptive HLS on bad networks, AV1 via dav1d, smooth offline playback, casting. The apps share the same FastAPI backend, API contract, design system and features as the web/PWA.

**Where libVLC is and is not used:**

| Surface | Playback engine | Why |
| --- | --- | --- |
| Web + PWA | **hls.js** (unchanged from master spec) | Browsers cannot run libVLC; there is no supported WebAssembly libVLC build |
| **Android app (first native target)** | **libVLC** (`org.videolan.android:libvlc-all`, pinned) for DRM-free titles; **Media3 ExoPlayer + Widevine** for titles whose licence requires DRM | libVLC has no Widevine/PlayReady/FairPlay; licensed studio content usually requires them |
| Desktop app (later) | libVLC (Qt/QML + libVLC, see `doc/libvlc/QtPlayer` in the VLC tree) | Same engine, native performance |
| iOS / tvOS (later) | VLCKit for DRM-free titles; AVPlayer + FairPlay for DRM titles | Same rule as Android |
| Server / encoding | **FFmpeg** (unchanged) | libVLC is a player, not the encoding pipeline |

---

## 1. Licensing rules (non-negotiable)

1. **Use libVLC only, as an unmodified, dynamically linked library** from VideoLAN's official published packages (Android AAR via Maven, VLCKit, libVLC desktop SDK). libVLC is **LGPLv2.1-or-later**, which allows a proprietary app that links it.
2. **Never copy code from the VLC application, its GUI modules, or any GPL-only module into Afterglow**, and never fork the VLC app. The VLC app is **GPLv2-or-later**; reusing it would force Afterglow to be released under the GPL.
3. If libVLC ever has to be patched, the patched library source must be published under the LGPL; avoid patching. Record the exact libVLC version in `docs/THIRD_PARTY.md`.
4. **LGPL compliance in the app:** an "Open-source licences" screen with libVLC's LGPL text and copyright; a written offer or link to the exact libVLC source used; users must be able to replace the libVLC library (dynamic linking satisfies this on desktop; on Android, ship the official AAR unmodified and document the source).
5. Check the licence of every libVLC **contrib dependency** shipped in the chosen package (some codecs are GPL; the official Android `libvlc-all` build is the reference). List them in `docs/THIRD_PARTY.md`.
6. **No VideoLAN branding:** do not use the VLC name, cone icon or UI in Afterglow; the credit appears only in licences/about.
7. This is engineering guidance, not legal advice; have a lawyer review `docs/THIRD_PARTY.md` before public release.

---

## 2. Rules carried over from the master spec

All non-negotiable rules in the master spec apply: honesty about status, small tested increments with reports, server-side enforcement, video never through FastAPI, signed short-lived URLs, no purple, no real film posters as placeholders, **commit as the repository owner (`HenryTech12`) with no Claude attribution lines**, ask only when blocked. Your first output is a **feature checklist** for the native app (section 9) before any code.

---

## AUTHORSHIP: every commit is authored by Odunayo (HenryTech12)

This overrides any default attribution behaviour. Do it before the first commit.

1. **Git identity for this repository** (run once in the repo root; do not change the global config):
   ```bash
   git config user.name  "HenryTech12"
   git config user.email "fakorodehenry@gmail.com"
   ```
   Every commit's **author and committer** must be `HenryTech12 <fakorodehenry@gmail.com>`. Never set `--author` to anything else.
2. **Turn off Claude attribution** in the project settings file `.claude/settings.json` (commit this file so it applies in every session):
   ```json
   {
     "attribution": { "commit": "", "pr": "" }
   }
   ```
3. **Never add** `Co-Authored-By: Claude …`, `🤖 Generated with Claude Code`, "Claude" signatures or any AI attribution to commit messages, PR titles, PR descriptions, tags, release notes or code comments, even if a tool or template suggests it.
4. **Verify after every commit** and fix before pushing:
   ```bash
   git log -1 --format='author=%an <%ae>%ncommitter=%cn <%ce>%n%n%B'
   ```
   If any Claude trailer or a different author appears, amend it (`git commit --amend` with the corrected message and `--reset-author`), then re-check. Report the check result in every increment report.
5. Before any push, run `git log --format='%an <%ae> | %cn <%ce>' origin/main..HEAD` (or against the base branch) and confirm every line is `HenryTech12 <fakorodehenry@gmail.com>`; grep the range for `Co-Authored-By` and `Generated with Claude` and confirm zero matches.
6. If a commit hook or CI tool adds trailers, disable that behaviour rather than working around it.

---

## 3. Android app architecture

| Area | Choice |
| --- | --- |
| Language/UI | Kotlin, Jetpack Compose, Material 3 heavily themed to the Afterglow tokens (midnight black, cinema red, restrained champagne gold, charcoal, warm ivory; Bricolage Grotesque + Inter; spaced AFTERGLOW wordmark; orb motif) |
| Structure | Multi-module Gradle: `app`, `core:design`, `core:network`, `core:data`, `core:player`, `feature:*` (home, browse, search, title, player, circles, parties, community, glow, downloads, settings, auth) |
| Pattern | MVVM + unidirectional state (StateFlow), Hilt DI, Coroutines |
| Network | Retrofit/OkHttp (or Ktor) client **generated from the backend OpenAPI**; WebSocket client for circles/parties/groups |
| Local data | Room (catalogue cache, watchlist, progress, offline queue), DataStore (prefs, data mode) |
| Background | WorkManager (downloads with Wi-Fi-only and night-window constraints, sync of offline progress/reactions, licence renewal) |
| Images | Coil with AVIF/WebP, size-aware requests, placeholders from the procedural art generator |
| Push | FCM for party invites, reminders, releases (respecting notification prefs and quiet hours) |
| Voice/video in parties | LiveKit Android SDK behind the same `rtc` interface |
| Min SDK | 24 (Android 7.0); test on a 2 GB RAM device |
| App size | Android App Bundle with ABI splits (libVLC is large); report the download size per ABI |

---

## 4. The player core: `PlayerEngine` abstraction

Create `core:player` with one interface and two implementations, chosen per title by the backend's playback authorization response (`engine: "libvlc" | "exoplayer_drm"`, driven by the licence field `drm_required`).

```kotlin
interface PlayerEngine {
    val state: StateFlow<PlayerState>        // idle, buffering, playing, paused, ended, error(code)
    val position: StateFlow<Long>            // ms
    fun prepare(source: PlaybackSource)      // signed HLS URL or local offline file + tracks
    fun play(); fun pause(); fun seekTo(ms: Long)
    fun setRate(rate: Float)                 // used for watch-party drift correction
    fun setMaxHeight(px: Int?)               // data modes
    fun selectSubtitle(track: SubtitleTrack?)
    fun addExternalSubtitle(url: String, lang: String) // on-demand translated WebVTT
    fun selectAudio(track: AudioTrack)
    fun release()
}
```

**`LibVlcEngine`** (default):
- One shared `LibVLC` instance per process; one `MediaPlayer` per screen; release in `onDestroy`.
- Hardware decoding on (`--avcodec-hw=any` / MediaCodec), fallback to software automatically.
- **Data modes → adaptive limits:** use the `adaptive` module options (verified in `modules/demux/adaptive` of the provided source): `:adaptive-maxheight` / `:adaptive-maxwidth` (Data Saver 360, Standard 720, High 1080, Best none, Auto none), `:adaptive-logic` (conservative start on mobile), `:adaptive-maxbuffer` tuned for 3G.
- **Codecs:** H.264 always; AV1 via dav1d (present in `modules/codec/dav1d.c`) only when the device decodes it smoothly. Measure decode on first AV1 playback (dropped frames, battery) and fall back to H.264 renditions via a manifest variant if it struggles; remember the result per device.
- **Encryption:** HLS AES-128 (supported in `modules/demux/adaptive/encryption`) with keys served by our key endpoint, authorized per session.
- **Subtitles:** WebVTT (supported in `modules/codec/webvtt`); external translated tracks via `libvlc_media_player_add_slave` / `MediaPlayer.addSlave`; styling from user settings.
- **Watch-party sync:** host `sync` events (position + server time). Compute target position; if drift > 0.5 s and < 3 s, nudge with `setRate(0.95…1.05)` until aligned; if ≥ 3 s, `seekTo`. Never stutter the picture unnecessarily.
- Events → `PlayerState`; network-drop recovery with exponential backoff and resume position; buffering indicator.
- **Casting:** libVLC renderer discovery (Chromecast) behind a "Cast" button; authorization still checked server-side; disabled for DRM titles.
- Picture-in-picture, background audio off by default, lock-screen controls via MediaSession.

**`ExoDrmEngine`** (licensed DRM titles only): Media3 ExoPlayer + Widevine, same interface, same UI.

The Compose player UI is engine-agnostic: controls, Skip intro/recap, next episode, CC menu (official / auto-generated / "More languages → auto-translate" with "Preparing…"), quality/data menu with GB/h, Movie Circle panel, reactions, clip, food button, double-tap ±10 s, auto-hide controls, landscape fullscreen.

---

## 5. Offline downloads (the main reason for native)

- Download button only when rights allow; quality picker with real size estimates; **Wi-Fi only** default; **Download at night** window (WorkManager constraints + scheduled window); smart downloads for series; queue, pause/resume, resume after network loss or app kill; storage meter; SD card option; expiry countdowns; delete watched/all.
- **DRM-free titles (libVLC path):** download the chosen HLS rendition's segments (or a single packaged file) to app-private storage, **encrypted at rest** (AES-GCM, key in Android Keystore, bound to account + device), licence record with expiry from the rights (e.g. 30 days to start, 48 h after first play), silent renewal when online; libVLC plays from a local decrypted stream (local proxy or custom media input callbacks, never writing clear files to shared storage).
- **DRM titles:** Media3 DownloadManager + Widevine offline licences.
- Offline progress, reactions and circle comments are queued in Room and synced on reconnect.
- **WhatsApp deep links** (`afterglow://download/{title}?token=…`, from the WhatsApp concierge) open this download flow after verifying the token server-side.

---

## 6. Native look and 2D + 3D feel (Compose)

- `Poster3D` equivalent: `graphicsLayer { rotationX; rotationY; cameraDistance }` driven by touch drag and, optionally, the gyroscope (user toggle), with layered depth (background, subject, floating title/badges), a moving glare highlight and spring-back.
- Hero stage with parallax layers and crisp 2D text, rotating featured titles; Top 10 3D carousel; orb (Canvas/AGSL shader on Android 13+, gradient fallback below); shared-element transitions (Compose `SharedTransitionLayout`) from card to detail.
- Reduced motion (system animator scale = 0) and Data Saver disable tilt, particles, autoplay.
- Performance: 60 fps on a mid-range device, baseline profiles, no jank in lists (LazyRow keys, stable models), startup < 2 s on a 2 GB device.

---

## 7. Feature parity

The Android app implements every **viewer-facing** feature of the master spec: guest mode (with the same limits and account merge), profiles, home rows, browse/filters, search, title detail with episodes, player, Movie Circles, Watch Parties hub + party room (invite or code only, accounts only, chat, voice/video, group food order), Community groups and debates, Glow (with Android speech recognition), clips, My list, downloads, notifications, settings, deep links from web, email, push and WhatsApp. **Studio (admin/creator) stays web-only.**

---

## 8. Build plan (Android, after master-spec Phase B step 8 has a working playback API)

1. Project scaffold, design system in Compose, API client generation, auth + guest mode, CI (lint, unit tests, assemble), crash reporting.
2. `core:player` with `LibVlcEngine` playing signed HLS from the real backend; data modes; subtitles; resume; error/retry. Measure startup time, time-to-first-frame on 3G profile, APK/AAB size.
3. Home, browse, search, title detail (with 3D posters), My list.
4. Movie Circles + reactions over WebSocket.
5. Offline downloads (DRM-free path), encryption at rest, expiry, WorkManager constraints.
6. Watch parties: hub, codes, invites, room sync with rate nudging, chat, LiveKit voice/video, group food order.
7. Community, Glow, clips, notifications (FCM), settings, deep links (including WhatsApp download links).
8. `ExoDrmEngine` + Widevine (online and offline) once a licence requires DRM.
9. Hardening: low-end device testing, battery and data-usage measurements, accessibility (TalkBack, font scaling, 48 dp targets), Play Store readiness, `docs/THIRD_PARTY.md` licence review.

Each step ends with tests, measurements and the report format from the master spec.

---

## 9. Your first task

1. Output the **native feature checklist** (sections 4–7) for confirmation.
2. Read the provided VLC source only as reference: confirm the libVLC APIs and module options you will use (adaptive options, add-slave, set-rate, renderer discovery, AES-128 HLS, dav1d, WebVTT) and list them with file paths. Do not build VLC from this tree; use VideoLAN's published libVLC packages, pinned to a version, and note it in `docs/THIRD_PARTY.md`.
3. Confirm tools: Android Studio / SDK, JDK 17, Gradle, a physical low-end Android test device or emulator profile.
4. Start Android step 1 and stop after its report.

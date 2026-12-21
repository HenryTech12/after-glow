# libVLC API audit (native player)

Verification, against real source, of every libVLC API and module option that `docs/NATIVE_LIBVLC.md` relies on.

**Sources read (read-only, not in this repository):**
- `videolan/vlc` `master` at `d629d48f2b91a49cbdd74395f6cbb3ffb96bf08c` (VLC 4.x line)
- `videolan/vlc` branch `3.0.x` at `73e31014b1995e972797e26c57fd915fb1a0d845`: the line the stable Android AAR is built from
- `org.videolan.android:libvlc-all:3.7.8` from Maven Central: `classes.jar` inspected with `javap`, native libraries inspected with `strings`

Nothing from the VLC tree is copied into Afterglow.

## Summary

| Need | Verified in C source (3.0.x and master) | Android Java API in libvlc-all 3.7.8 | Status |
| --- | --- | --- | --- |
| Data-mode resolution caps | `adaptive-maxwidth`, `adaptive-maxheight` (`modules/demux/adaptive/adaptive.cpp`) | `Media.addOption(":adaptive-maxheight=360")` | Verified |
| Conservative ABR start | `adaptive-logic` with values `predictive`, `nearoptimal`, `rate`, `fixedrate`, `lowest`, `highest` (same file) | `Media.addOption(":adaptive-logic=…")` | Verified |
| 3G buffer tuning | `adaptive-maxbuffer` in **ms**, default 30 000 (`adaptive.cpp`; default in `modules/demux/adaptive/logic/BufferingLogic.cpp`) | `Media.addOption` | Verified |
| Live delay / low latency | `adaptive-livedelay`, `adaptive-lowlatency` | `Media.addOption` | Verified (not needed for VOD) |
| External subtitles (translated WebVTT) | `libvlc_media_player_add_slave(mp, libvlc_media_slave_type_subtitle, uri, select)` (`include/vlc/libvlc_media_player.h`; enum in `include/vlc/libvlc_media.h`) | `MediaPlayer.addSlave(int type, Uri, boolean select)` and `addSlave(int, String, boolean)` | Verified |
| Watch-party rate nudging | `libvlc_media_player_set_rate(mp, float)` (`libvlc_media_player.h`) | `MediaPlayer.setRate(float)` | Verified |
| Casting | `libvlc_renderer_discoverer_new/start` (`include/vlc/libvlc_renderer_discoverer.h`), `libvlc_media_player_set_renderer`; Chromecast in `modules/stream_out/chromecast/`, mDNS discovery in `modules/services_discovery/microdns.c` | `RendererDiscoverer(ILibVLC, name)`, `RendererDiscoverer.list(ILibVLC)`, `start()`, `MediaPlayer.setRenderer(RendererItem)` | Verified |
| AES-128 HLS | `CommonEncryption::Method::AES_128` (`modules/demux/adaptive/encryption/CommonEncryption.cpp`, `Keyring.cpp`), `METHOD=AES-128` key tag parsed in `modules/demux/hls/playlist/Parser.cpp`, applied in `HLSSegment.cpp` | Transparent (HLS demux) | Verified |
| AV1 | `modules/codec/dav1d.c`; "Dav1d video decoder" present in the AAR's `libvlc.so` | Transparent | Verified |
| WebVTT | `modules/codec/webvtt/` (`webvtt.c`, `subsvtt.c`, CSS styling in `css_*.c`); present in the AAR | Transparent | Verified |
| Hardware decoding | **See correction below** | `Media.setHWDecoderEnabled(boolean enabled, boolean force)` | Verified |
| Shared engine | — | `LibVLC(Context, List<String> options)` | Verified |

## Corrections to the native spec

1. **`--avcodec-hw=any` is not the Android mechanism, and it no longer exists in VLC 4.** In `3.0.x` it is a desktop FFmpeg hardware-acceleration option (`modules/codec/avcodec/avcodec.c`). In `master` it is `add_obsolete_string("avcodec-hw") /* removed since 4.0.0 */`. On Android, hardware decoding is the `mediacodec` module (`modules/codec/omxil/mediacodec.c`, enabled only on request). Use `Media.setHWDecoderEnabled(true, false)`: hardware first, with automatic fallback to software.
2. **Version line.** The newest stable `libvlc-all` is **3.7.8** (VLC 3.x). The 4.0 builds are only `4.0.0-eapNN` previews. The pinned engine is therefore VLC 3.x, and the 3.0.x branch is the reference that matters. Every API above exists in both lines.
3. **Units.** `adaptive-maxbuffer` and `adaptive-livedelay` are in milliseconds.

## Proposed mapping (to implement in Android step 2)

| Data mode | `:adaptive-maxheight` | `:adaptive-logic` | `:adaptive-maxbuffer` (ms) |
| --- | --- | --- | --- |
| Data Saver | 360 | `predictive` | 20000 |
| Standard | 720 | `predictive` | 30000 |
| High | 1080 | default | 30000 |
| Best / Auto | unset | default | 30000 |

These are starting values. They must be measured on a 3G network profile in step 2 before they are fixed.

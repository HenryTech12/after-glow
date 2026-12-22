# Marketing video prompts

Source: `CLAUDE.md` section 9, copied word for word. Each prompt produces one continuous 8-second extreme-macro shot (no cuts) for a scroll-driven marketing page: 0–100% scroll scrubs 0–8 s and reverses on scroll up.

The videos are generated outside this repository. Until they are supplied, the marketing pages use generated placeholder frames, and they say so.

## Delivery format for each video
- 8 s, 24 fps, no cuts, landscape master; a 9:16 crop is made from it for phones.
- Delivered as either ~120–160 WebP/AVIF frames (~30–60 KB each) or an all-intra MP4 (`ffmpeg -g 1`).
- Frame 1 is the page's LCP image.
- A ~12-still fallback set (≤ 1.5 MB in total) for Data Saver, slow networks and reduced motion.
- Palette: black, cinema red and champagne gold. No purple.

## Frame by Frame

Route: `/` (marketing home). Sells: Global catalogue.

> "Single continuous extreme macro tracking shot along a 35mm film strip, 8 seconds, no cuts. Sprocket holes pass like tunnel lights; each film frame holds a different glowing scene: Lagos skyline at dusk, rainy Seoul street at night, painted anime forest, colourful Bollywood dance, neon Hollywood boulevard. The strip curls and the camera passes through one sprocket hole into deep red light that resolves into a glowing red-to-gold sphere. Black, cinema red and champagne gold palette, photoreal macro, shallow depth of field, 24fps."

## Into the Light

Route: `/experience`. Sells: Premium brand.

> "Single continuous extreme macro shot, 8 seconds, no cuts. Begins on a glowing tungsten projector filament, pulls back through dusty condenser glass with floating particles, flies forward through stacked lens elements with chromatic ring reflections, bursts into a cinema projector beam where dust becomes stars that gather into a glowing red-to-gold sphere. Black background, cinema red and champagne gold, anamorphic flares, photoreal, 24fps."

## The Tear

Route: `/together`. Sells: Circles, parties, community.

> "Single continuous extreme macro shot, 8 seconds, no cuts. A single tear on a dark-skinned person's lower eyelash reflects a glowing cinema screen; the camera pushes into the reflection, transitions seamlessly into the iris with warm red and gold fibres like a canyon landscape, dives into the black pupil which opens into a dark cinema hall lit by hundreds of small glowing phone screens. Moody, cinema red and gold, photoreal, 24fps."

## One Pixel

Route: `/technology`. Sells: Low-bandwidth streaming (users + investors).

> "Single continuous extreme macro shot, 8 seconds, no cuts. A fingertip touches a smartphone screen; the camera dives into one pixel revealing glowing red, green and blue subpixel towers, flies between them as streams of red and gold light rush past, the streams briefly flicker then flow smoothly, and the camera emerges out of the phone screen into a warm cinematic sunset over a city. Dark, cinema red and gold, photoreal macro, 24fps."

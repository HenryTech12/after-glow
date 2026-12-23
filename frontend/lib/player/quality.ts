// Data modes in the player (spec 6 and 8.7): each mode caps the rendition height, and the menu
// shows what an hour costs at that cap, from the stream's measured bitrates.
import type { PlaybackRendition, VideoCodec } from '@/lib/api/types'
import type { DataMode } from '@/lib/store/preferences'

/** Highest rendition each mode allows. Auto follows the network's Data Saver hint. */
export const MODE_HEIGHT_CAP: Record<DataMode, number> = {
  auto: Number.POSITIVE_INFINITY,
  saver: 360,
  standard: 720,
  high: 1080,
  best: Number.POSITIVE_INFINITY,
}

export const MODE_DESCRIPTIONS: Record<DataMode, string> = {
  auto: 'Adjusts to your connection',
  saver: '240–360p, saves the most data',
  standard: 'Up to 720p',
  high: 'Up to 1080p',
  best: 'Highest quality available',
}

export function heightCap(mode: DataMode, saverHint: boolean): number {
  if (mode === 'auto' && saverHint) return MODE_HEIGHT_CAP.saver
  return MODE_HEIGHT_CAP[mode]
}

/** The rendition a cap ends up playing at most: the tallest within the cap, else the smallest. */
export function topRendition(
  renditions: readonly PlaybackRendition[],
  codec: VideoCodec,
  cap: number,
): PlaybackRendition | null {
  const ladder = renditions.filter((r) => r.codec === codec).sort((a, b) => a.height - b.height)
  if (ladder.length === 0) return null
  const within = ladder.filter((r) => r.height <= cap)
  return within.at(-1) ?? ladder[0] ?? null
}

/** Gigabytes an hour of playback uses at a given average bitrate. */
export function gbPerHour(bitsPerSecond: number): number {
  return (bitsPerSecond * 3600) / 8 / 1e9
}

export function formatGbPerHour(gb: number): string {
  if (gb >= 1) return `${gb.toFixed(1)} GB/h`
  if (gb >= 0.1) return `${gb.toFixed(2)} GB/h`
  return `${Math.max(1, Math.round(gb * 1000))} MB/h`
}

/** The data estimate shown next to a mode: "up to 0.11 GB/h". */
export function modeEstimate(
  renditions: readonly PlaybackRendition[],
  codec: VideoCodec,
  mode: DataMode,
  saverHint: boolean,
): string | null {
  const top = topRendition(renditions, codec, heightCap(mode, saverHint))
  return top ? `up to ${formatGbPerHour(gbPerHour(top.average_bps))}` : null
}

/**
 * hls.js level cap for a height cap: the index of the tallest level within it (levels are
 * ordered by bitrate), -1 for no cap, 0 when even the smallest level is taller.
 */
export function levelCapIndex(levels: readonly { height: number }[], cap: number): number {
  if (!Number.isFinite(cap)) return -1
  let index = 0
  levels.forEach((level, i) => {
    if (level.height <= cap) index = i
  })
  return index
}

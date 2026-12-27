// Which camera tiles show video (D-081). Video costs bandwidth and battery that the film needs,
// so phones show at most four live video tiles; everyone else is an avatar that glows while
// they speak. The pinned tile always shows, then whoever spoke most recently.
import type { CallPeer } from './engine'

export const MOBILE_VIDEO_TILES = 4

export function videoTiles(
  peers: readonly CallPeer[],
  options: { pinned: string | null; max: number; recentSpeakers: readonly string[] },
): string[] {
  const withCamera = peers.filter((p) => p.camera)
  const rank = (p: CallPeer) => {
    if (p.id === options.pinned) return -2
    if (p.local) return -1
    const i = options.recentSpeakers.indexOf(p.id)
    return i === -1 ? options.recentSpeakers.length : i
  }
  return [...withCamera]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, Math.max(0, options.max))
    .map((p) => p.id)
}

/** Most recent speaker first; each person once. */
export function noteSpeakers(recent: readonly string[], speakingNow: readonly string[]): string[] {
  return [...speakingNow, ...recent.filter((id) => !speakingNow.includes(id))].slice(0, 20)
}

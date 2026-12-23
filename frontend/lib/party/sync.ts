// Synced playback in a party room (spec 8.9). Each member plays from the CDN under their own
// authorization; the room only shares the host's state: a position, whether it is playing, and
// the server time it was taken at. Clients correct their own drift against that.
import type { PartyPlayback } from '@/lib/api/types'

/** A member more than this far from the room is moved back to it. */
export const DRIFT_LIMIT_SEC = 0.5

/** Server clock minus this device's clock, from a response's server time. */
export function clockOffset(serverTime: string, receivedAt: number): number {
  return Date.parse(serverTime) - receivedAt
}

/** Where the room is now, on this device's clock. */
export function expectedPosition(
  playback: PartyPlayback,
  offsetMs: number,
  localNow: number,
  duration: number,
): number {
  const serverNow = localNow + offsetMs
  const elapsed = playback.playing ? (serverNow - Date.parse(playback.updated_at)) / 1000 : 0
  return Math.min(Math.max(0, playback.position_sec + elapsed), duration)
}

/** The position to seek to when this member has drifted, or null when close enough. */
export function driftCorrection(local: number, expected: number): number | null {
  return Math.abs(local - expected) > DRIFT_LIMIT_SEC ? expected : null
}

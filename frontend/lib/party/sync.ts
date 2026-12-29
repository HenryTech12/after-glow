// Synced playback in a party room (spec 8.9, D-080). Each member plays the film from the CDN
// under their own authorization. The room shares only the host's state: a position, whether it
// is playing, and the server time it was taken at. Each client corrects its own drift: small
// drift is closed by speeding up or slowing down a little, which nobody notices; only a large
// gap jumps (a seek rebuffers, so it is the last resort).
import type { PartyPlayback } from '@/lib/api/types'

/** Drift under this is left alone (frame timing and network jitter). */
export const DEAD_BAND_SEC = 0.3
/** Drift over this seeks straight to the room: a speed change could not close it in time. */
export const HARD_SEEK_SEC = 1
/** The speed change aims to close the gap (down to TARGET_SEC) in about this long, so any drift
 * the speed can fix is back in the dead band within 5 s, even on a slow device. */
export const SETTLE_SEC = 2
/** Once a speed change has started it goes on down to this, not just to the dead band's edge,
 * so the member ends near the room rather than on the edge of drifting out again. */
export const TARGET_SEC = 0.1
/** Speed changes, as a fraction of normal speed. Browsers keep the pitch, so up to 25 % for a
 * few seconds is heard as a slight hurry or drawl, not as chipmunk voices. */
export const MIN_NUDGE = 0.05
export const MAX_NUDGE = 0.25

export type Correction =
  { kind: 'none' } | { kind: 'rate'; rate: number } | { kind: 'seek'; to: number }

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

/** How to bring a member at `local` seconds to the room at `expected`. When paused, any
 * noticeable gap is a seek: speed changes only work while the film plays. `nudging`: a speed
 * change is already under way (it then runs on to TARGET_SEC). */
export function correction(
  local: number,
  expected: number,
  playing: boolean,
  nudging = false,
): Correction {
  const drift = expected - local
  const gap = Math.abs(drift)
  if (gap <= (nudging && playing ? TARGET_SEC : DEAD_BAND_SEC)) return { kind: 'none' }
  if (gap > HARD_SEEK_SEC || !playing) return { kind: 'seek', to: expected }
  const nudge = Math.min(MAX_NUDGE, Math.max(MIN_NUDGE, (gap - TARGET_SEC) / SETTLE_SEC))
  // Behind the room: a little faster. Ahead: a little slower.
  return { kind: 'rate', rate: 1 + Math.sign(drift) * nudge }
}

/** One clock reading: when the ping left, the server's clock, and when the pong came back. */
export interface ClockSample {
  sent: number
  server: number
  received: number
}

/** The offset from the readings with the shortest round trips (their halfway guess is the most
 * accurate), NTP-style. Null with no readings. */
export function bestOffset(samples: readonly ClockSample[]): number | null {
  if (samples.length === 0) return null
  const ranked = [...samples].sort((a, b) => a.received - a.sent - (b.received - b.sent))
  const best = ranked.slice(0, Math.max(1, Math.ceil(ranked.length / 3)))
  const offsets = best.map((s) => s.server - (s.sent + s.received) / 2)
  return offsets.reduce((a, b) => a + b, 0) / offsets.length
}

// Where adaptive streaming starts (spec 7.1, Increment 8): from the browser's network hints, so
// a fast connection starts sharp and a slow one starts at once at a low rung. hls.js picks the
// first rung from this estimate, then measures.

interface NetworkHints {
  effectiveType?: string
  downlink?: number
  /** Round-trip time in ms, as the browser measures it (rounded to 25 ms by Chrome). */
  rtt?: number
  saveData?: boolean
}

/** When the browser gives no hint: about 3G, a safe start on mobile data. */
export const DEFAULT_START_BPS = 400_000
const MIN_START_BPS = 150_000
/**
 * The first segment never comes from above 360p (360p peaks at about 0.8 Mb/s with its audio,
 * 480p at 1.3 Mb/s), however fast the hints say the connection is: a small first segment shows
 * the first frame sooner on a connection that is slower than its hint, and hls.js climbs to
 * the sharpest rung the measured bandwidth allows within a few segments. hls.js picks the
 * highest rung whose peak fits 0.95 × this estimate. Slower hints start lower (240p).
 */
const MAX_START_BPS = 900_000
/** A slow connection whatever its label: under 2 Mb/s down or 250 ms and more round trip. */
const SLOW_DOWNLINK_MBPS = 2
const SLOW_RTT_MS = 250

/** True when the hints say 3G or worse, or a 4G link that measures slow (D-076). */
export function isSlow(hints: NetworkHints): boolean {
  if (['slow-2g', '2g', '3g'].includes(hints.effectiveType ?? '')) return true
  if (typeof hints.downlink === 'number' && hints.downlink > 0) {
    if (hints.downlink < SLOW_DOWNLINK_MBPS) return true
  }
  return typeof hints.rtt === 'number' && hints.rtt >= SLOW_RTT_MS
}

/** Bits per second to assume until the first segments are measured. */
export function startEstimate(hints: NetworkHints | undefined | null): number {
  if (!hints) return DEFAULT_START_BPS
  if (hints.saveData) return 300_000
  if (hints.effectiveType === 'slow-2g' || hints.effectiveType === '2g') return MIN_START_BPS
  // Slow or 3G: the first segment is 240p, the smallest picture, so it arrives soonest; the
  // first segment of every rung is 2 s long (D-076), half the others.
  if (isSlow(hints)) return DEFAULT_START_BPS
  // downlink is the browser's own estimate in Mb/s (rounded, capped at 10 by Chrome). Keep a
  // margin: a first segment that loads in time matters more than the sharpest first seconds.
  if (typeof hints.downlink === 'number' && hints.downlink > 0) {
    const bps = hints.downlink * 1_000_000 * 0.7
    return Math.round(Math.min(MAX_START_BPS, Math.max(MIN_START_BPS, bps)))
  }
  return hints.effectiveType === '4g' ? MAX_START_BPS : DEFAULT_START_BPS
}

export function networkHints(): NetworkHints | null {
  if (typeof navigator === 'undefined') return null
  return (navigator as Navigator & { connection?: NetworkHints }).connection ?? null
}

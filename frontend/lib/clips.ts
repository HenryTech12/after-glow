// Clip rules (spec 8.12), shared by the clip panel and the mock server; the API keeps the same.
export const CLIP_MAX_SEC = 60
export const CLIP_MIN_SEC = 3
/** No clips after this share of the runtime, so endings stay unspoiled. */
export const CLIP_LAST_FRACTION = 0.85

/** The initial range: the 15 seconds before the viewer's moment, inside the allowed part. */
export function defaultRange(position: number, duration: number): [number, number] {
  const last = duration * CLIP_LAST_FRACTION
  const end = Math.min(Math.max(position, CLIP_MIN_SEC * 2), last)
  return [Math.max(0, Math.round(end - 15)), Math.round(end * 10) / 10]
}

/** Why a range cannot be clipped, or null. */
export function clipProblem(start: number, end: number, duration: number): string | null {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    return 'Choose where the clip starts and ends.'
  if (end - start > CLIP_MAX_SEC) return 'Clips can be up to 60 seconds.'
  if (end - start < CLIP_MIN_SEC) return 'Clips need at least 3 seconds.'
  if (end > duration * CLIP_LAST_FRACTION)
    return 'Clips can’t include the last part of a film, so endings stay unspoiled.'
  return null
}

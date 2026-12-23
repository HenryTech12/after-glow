/** Player clock: "4:07", "1:05:03". */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** Spoken form for screen readers: "1 hour 5 minutes 3 seconds". */
export function spokenClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const parts: [number, string][] = [
    [Math.floor(s / 3600), 'hour'],
    [Math.floor((s % 3600) / 60), 'minute'],
    [s % 60, 'second'],
  ]
  const words = parts.filter(([n]) => n > 0).map(([n, unit]) => `${n} ${unit}${n === 1 ? '' : 's'}`)
  return words.length ? words.join(' ') : '0 seconds'
}

/** "12 min left", "1 h 4 min left", "Less than a minute left". */
export function timeLeft(remainingSeconds: number): string {
  const minutes = Math.round(remainingSeconds / 60)
  if (minutes < 1) return 'Less than a minute left'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m} min left`
  return m === 0 ? `${h} h left` : `${h} h ${m} min left`
}

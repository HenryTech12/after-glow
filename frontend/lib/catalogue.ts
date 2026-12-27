import type { TitleSummary } from '@/lib/api/types'
import type { ArtSeed } from '@/lib/art/meta'

/** The art generator's seed for a catalogue title. */
export function artSeed(t: { title: string; artwork: TitleSummary['artwork'] }): ArtSeed {
  const { key, ...rest } = t.artwork
  return { slug: key, title: t.title, ...rest }
}

export const titleHref = (t: Pick<TitleSummary, 'slug'> | { slug: string }) => `/title/${t.slug}`
export const watchHref = (t: { slug: string }) => `/watch/${t.slug}`

export function formatRuntime(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** "Fri, 8 Jan, 20:00" in the viewer's own time; the year only when it isn't this one. */
export function formatRelease(iso: string, now = new Date()): string {
  const d = new Date(iso)
  return d.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Short metadata line: "2026 · Thriller · 1 h 52 min" or "2025 · 3 seasons". */
export function metaLine(t: TitleSummary): string {
  const length =
    t.kind === 'series'
      ? `${t.seasons_count ?? 1} season${t.seasons_count === 1 ? '' : 's'}`
      : formatRuntime(t.runtime_min)
  return [String(t.year), t.genres[0]?.name, length].filter(Boolean).join(' · ')
}

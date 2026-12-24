// Browse filters (spec 8.4): the URL's query string to an API query, shared by the browse
// pages (server, first page in the HTML) and BrowseView (client, D-055). No React here.

import type { Page, SortOrder, TitleKind, TitleQuery, TitleSummary } from '@/lib/api/types'

export interface BrowsePreset {
  kind?: TitleKind
  genre?: string
}

/** URL parameters this view owns. Presets (e.g. Anime = genre anime) cannot be overridden. */
export const FILTER_KEYS = [
  'kind',
  'genre',
  'country',
  'language',
  'subtitles',
  'year',
  'rating',
  'length',
  'mood',
  'sort',
] as const
export type FilterKey = (typeof FILTER_KEYS)[number]

export const SORTS: { value: SortOrder; label: string }[] = [
  { value: 'popular', label: 'Most popular' },
  { value: 'newest', label: 'Newest' },
  { value: 'rating', label: 'Highest rated' },
  { value: 'title', label: 'A to Z' },
]

export const YEARS = [
  { value: '2026', label: '2026' },
  { value: '2025', label: '2025' },
  { value: '2024', label: '2024' },
  { value: 'older', label: '2023 and earlier' },
]

export const RATINGS = [
  { value: '4', label: '4 stars and up' },
  { value: '4.5', label: '4.5 stars and up' },
]

export const LENGTHS = [
  { value: '90', label: 'Under 90 min' },
  { value: '120', label: 'Under 2 hours' },
]

export const PAGE_SIZE = 18

/** Turns the URL's filter values into an API query, applying the page preset last. */
export function toQuery(params: URLSearchParams, preset: BrowsePreset): TitleQuery {
  const get = (k: FilterKey) => params.get(k) || undefined
  const year = get('year')
  const kind = get('kind')
  const sort = get('sort')
  const rating = get('rating')
  const length = get('length')
  return {
    kind: preset.kind ?? (kind === 'movie' || kind === 'series' ? kind : undefined),
    genre: preset.genre ?? get('genre'),
    country: get('country'),
    language: get('language'),
    subtitles: get('subtitles'),
    mood: get('mood'),
    year_from: year && year !== 'older' ? Number(year) : undefined,
    year_to: year === 'older' ? 2023 : year ? Number(year) : undefined,
    min_rating: rating && RATINGS.some((r) => r.value === rating) ? Number(rating) : undefined,
    max_runtime: length && LENGTHS.some((l) => l.value === length) ? Number(length) : undefined,
    sort: SORTS.some((s) => s.value === sort) ? (sort as SortOrder) : undefined,
    limit: PAGE_SIZE,
  }
}

/** A Next.js `searchParams` object as URLSearchParams (repeated keys keep their first value). */
export function toSearchParams(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(record)) {
    const first = Array.isArray(value) ? value[0] : value
    if (first !== undefined) params.set(key, first)
  }
  return params
}

/** The first page of results rendered on the server, with the query it answers. */
export interface FirstPage {
  query: TitleQuery
  page: Page<TitleSummary>
}

/** Same query? Both sides build it with toQuery, so the keys are in the same order. */
export function sameQuery(a: TitleQuery, b: TitleQuery): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

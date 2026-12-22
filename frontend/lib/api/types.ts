// The /api/v1 contract the frontend relies on (spec section 14): snake_case JSON, ISO-8601 UTC,
// cursor pagination {items, next_cursor}, errors {error: {code, message, request_id}}.
// The MSW mocks implement exactly this; the FastAPI OpenAPI schema replaces it module by module
// in Phase B. Kept free of path aliases so Node can load it directly (see DECISIONS D-024).

export type TitleKind = 'movie' | 'series'
export type Quality = 'SD' | 'HD' | '4K'
export type SortOrder = 'popular' | 'newest' | 'rating' | 'title'

/** Original procedural artwork, addressed by key: /art/{key}/{aspect}-{file}. */
export interface Artwork {
  key: string
  kicker?: string
  scene?: 'hills' | 'city' | 'sea' | 'neon' | 'desert' | 'forest'
  subject?: 'lone' | 'pair' | 'rider' | 'dancer' | 'crowd'
  palette?: string
}

export interface NamedRef {
  slug: string
  name: string
}

export interface TitleSummary {
  id: string
  slug: string
  title: string
  kind: TitleKind
  year: number
  /** Movies: running time. Series: typical episode length. */
  runtime_min: number
  seasons_count: number | null
  age_rating: string
  /** Average viewer rating, 0–5. */
  rating: number
  rating_count: number
  genres: NamedRef[]
  /** ISO 3166-1 alpha-2 country of origin. */
  country: string
  original_language: string
  audio_languages: string[]
  subtitle_languages: string[]
  /** Subtitles can be auto-translated into more languages on request. */
  auto_translate: boolean
  moods: string[]
  synopsis: string
  quality: Quality
  is_new: boolean
  /** Licence flag: guests may play this title without an account. */
  guest_playback_allowed: boolean
  downloads_allowed: boolean
  clips_allowed: boolean
  artwork: Artwork
}

export interface Credit {
  person: NamedRef
  /** Character name for cast, job for crew. */
  role: string
}

export interface Episode {
  id: string
  number: number
  title: string
  synopsis: string
  runtime_min: number
}

export interface Season {
  number: number
  year: number
  episodes: Episode[]
}

export interface ReactionPeak {
  /** Position in the film as a fraction 0–1 (spoiler-free: no description of the scene). */
  at: number
  kind: 'gasp' | 'laugh' | 'cry' | 'cheer'
}

export interface TitleDetail extends TitleSummary {
  tagline: string
  cast: Credit[]
  crew: Credit[]
  seasons: Season[]
  /** Reaction intensity across the runtime in equal bins, each 0–1. */
  reaction_heat: number[]
  reaction_peaks: ReactionPeak[]
  availability: {
    /** Human-readable territory note, e.g. "Available worldwide". */
    regions: string
    downloads: boolean
    clips: boolean
  }
}

export interface Review {
  id: string
  author: string
  rating: number
  body: string
  spoiler: boolean
  created_at: string
  helpful_count: number
}

export interface Page<T> {
  items: T[]
  next_cursor: string | null
}

export interface HeroEntry {
  title: TitleSummary
  badge: string
  watching_now: number
}

export interface RankedTitle {
  rank: number
  title: TitleSummary
}

export interface Moment {
  id: string
  title: TitleSummary
  /** Scene position in seconds; the circle opens at this timestamp. */
  at_sec: number
  live_count: number
  /** Live reaction intensity, 0–1. */
  reaction_level: number
}

export interface Collection {
  slug: string
  title: string
  items: TitleSummary[]
}

export interface HomeFeed {
  hero: HeroEntry[]
  top10: { country: string; country_name: string; items: RankedTitle[] }
  moments: Moment[]
  rows: Collection[]
}

export interface Facets {
  genres: NamedRef[]
  countries: { code: string; name: string }[]
  languages: { code: string; name: string }[]
  moods: NamedRef[]
  years: { min: number; max: number }
}

export interface TitleQuery {
  kind?: TitleKind
  genre?: string
  country?: string
  language?: string
  mood?: string
  year_from?: number
  year_to?: number
  min_rating?: number
  max_runtime?: number
  /** Only titles with subtitles in this language. */
  subtitles?: string
  sort?: SortOrder
  cursor?: string
  limit?: number
}

export type SearchHit =
  | { type: 'title'; title: TitleSummary; score: number }
  | { type: 'person'; person: NamedRef; known_for: string[]; score: number }
  | { type: 'genre'; genre: NamedRef; score: number }
  | { type: 'mood'; mood: NamedRef; score: number }

export interface SearchResults {
  query: string
  items: SearchHit[]
  /** True when no exact match was found and results are close (typo-tolerant) matches. */
  close_matches: boolean
}

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string; details?: unknown }
}

/** The fields a poster card renders: what list pages send to the client per title. */
export type CardTitle = Pick<
  TitleSummary,
  'id' | 'slug' | 'title' | 'artwork' | 'is_new' | 'rating'
>

export function toCardTitle(t: CardTitle): CardTitle {
  return {
    id: t.id,
    slug: t.slug,
    title: t.title,
    artwork: t.artwork,
    is_new: t.is_new,
    rating: t.rating,
  }
}

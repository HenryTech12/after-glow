// Expands the seed list into API contract objects, deterministically (same output every run, on
// server and client), and implements the catalogue queries the mock handlers serve.
import type {
  Collection,
  Episode,
  Facets,
  HomeFeed,
  Moment,
  Page,
  ReactionPeak,
  Review,
  SearchHit,
  SearchResults,
  Season,
  TitleDetail,
  TitleQuery,
  TitleSummary,
} from '../../lib/api/types.ts'
import { rngFor } from '../../lib/art/random.ts'
import { COUNTRIES, GENRES, LANGUAGES, MOODS, SEED_TITLES, type SeedTitle } from './seed.ts'

/** Mock "today", so ages like "new this week" and review dates never drift between runs. */
export const MOCK_NOW = Date.UTC(2026, 11, 20, 18, 0, 0)
export const HOME_COUNTRY = 'NG'
const HEAT_BINS = 48

const EPISODE_NAMES = [
  'The Arrival',
  'Old Debts',
  'Night Market',
  'What the River Knows',
  'Second Chances',
  'The Long Way Round',
  'Borrowed Time',
  'Under the Bridge',
  'Homecoming',
  'Small Hours',
  'The Offer',
  'Thunder in the Distance',
  'A Quiet Word',
  'Crossroads',
  'Last Orders',
  'First Light',
]

const REVIEWERS = [
  'Adaeze O.',
  'Tunde B.',
  'Hyun-woo K.',
  'Priya S.',
  'Kwame A.',
  'Yuki T.',
  'Fatima G.',
  'Liam R.',
  'Chioma N.',
  'Sofia M.',
]

const REVIEW_LINES: Record<number, string[]> = {
  5: [
    'Watched it twice in one weekend. The final act had the whole room on its feet.',
    'Beautifully made. The music alone is worth it.',
    'One of the best things I have seen this year, and I watch a lot.',
  ],
  4: [
    'Strong performances and a story that stays with you. A little slow in the middle.',
    'Great with friends. We paused three times just to argue about it.',
    'The cinematography is stunning. Some dialogue felt rushed.',
  ],
  3: [
    'Good idea, uneven execution. Still glad I watched it.',
    'Fun enough for a Sunday evening. Not one I will rewatch.',
  ],
}

const SPOILER_LINES = [
  'That twist at the end changes how you see the first scene completely.',
  'I did not expect who was behind it all. Rewatch the opening with that in mind.',
]

function titleId(slug: string): string {
  // Stable opaque-looking id; the real API uses UUIDs.
  const n = Math.floor(rngFor(slug, 'id')() * 0xffffffff)
  return `ttl_${n.toString(36).padStart(7, '0')}`
}

function toSummary(s: SeedTitle): TitleSummary {
  return {
    id: titleId(s.slug),
    slug: s.slug,
    title: s.title,
    kind: s.kind,
    year: s.year,
    runtime_min: s.runtime,
    seasons_count: s.seasons ? s.seasons.length : null,
    age_rating: s.age,
    rating: s.rating,
    rating_count: s.votes,
    genres: s.genres.map((g) => ({ slug: g, name: GENRES[g] ?? g })),
    country: s.country,
    original_language: s.lang,
    audio_languages: s.audio ?? [s.lang],
    subtitle_languages: s.subs,
    auto_translate: true,
    moods: s.moods,
    synopsis: s.synopsis,
    quality: s.quality,
    is_new: Boolean(s.isNew),
    guest_playback_allowed: Boolean(s.guest),
    downloads_allowed: Boolean(s.downloads),
    clips_allowed: Boolean(s.clips),
    artwork: { key: s.slug, ...s.art },
  }
}

const WEEK_MS = 7 * 86_400_000

/** Fridays at 19:00 UTC: the next one after `now`, then one a week. The same answer all week,
 * so a page rendered on the server and in the browser agree. */
export function releaseSlot(now: number, index: number): string {
  const d = new Date(now)
  const friday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 19)
  let at = friday + ((5 - d.getUTCDay() + 7) % 7) * 86_400_000
  if (at <= now) at += WEEK_MS
  return new Date(at + index * WEEK_MS).toISOString()
}

function buildSeasons(s: SeedTitle): Season[] {
  if (!s.seasons) return []
  const rng = rngFor(s.slug, 'episodes')
  let nameIndex = Math.floor(rng() * EPISODE_NAMES.length)
  const last = s.seasons.length - 1
  const now = Date.now()
  return s.seasons.map((count, si) => {
    const episodes: Episode[] = Array.from({ length: count }, (_, ei) => {
      const name = EPISODE_NAMES[nameIndex++ % EPISODE_NAMES.length] ?? 'Episode'
      return {
        id: `${titleId(s.slug)}_s${si + 1}e${ei + 1}`,
        number: ei + 1,
        title: name,
        synopsis: `${s.title}, season ${si + 1}: ${name.toLowerCase()}.`,
        runtime_min: Math.max(18, Math.round(s.runtime + (rng() - 0.5) * 10)),
      }
    })
    const coming = si === last ? Math.min(s.upcoming ?? 0, count) : 0
    for (let k = 0; k < coming; k++) {
      const ep = episodes[count - coming + k]
      if (ep) ep.releases_at = releaseSlot(now, k)
    }
    return { number: si + 1, year: Math.min(s.year + si, 2026), episodes }
  })
}

function buildHeat(s: SeedTitle): { heat: number[]; peaks: ReactionPeak[] } {
  const rng = rngFor(s.slug, 'heat')
  const kindsByMood: Record<string, ReactionPeak['kind']> = {
    thrilled: 'gasp',
    scared: 'gasp',
    'mind-bent': 'gasp',
    laughing: 'laugh',
    cosy: 'laugh',
    moved: 'cry',
  }
  const peakCount = 3 + Math.floor(rng() * 3)
  const peaks: ReactionPeak[] = Array.from({ length: peakCount }, (_, i) => ({
    at: Math.min(0.97, (i + 0.5 + (rng() - 0.5) * 0.6) / peakCount),
    kind:
      i === peakCount - 1 ? 'cheer' : (kindsByMood[s.moods[i % s.moods.length] ?? ''] ?? 'gasp'),
  }))
  const heat = Array.from({ length: HEAT_BINS }, (_, b) => {
    const x = (b + 0.5) / HEAT_BINS
    const base = 0.12 + rng() * 0.1
    const bump = peaks.reduce((acc, p) => acc + Math.exp(-((x - p.at) ** 2) / 0.002), 0)
    return Math.round(Math.min(1, base + bump * 0.8) * 100) / 100
  })
  return { heat, peaks }
}

/** Seed titles licensed only in Africa and Europe; the rest are worldwide. The real API's seed
 * (scripts/export-catalogue-seed.mjs) and the Studio mock use the same lists. */
export const AFRICA_EUROPE = ['NG', 'GH', 'KE', 'ZA', 'SN', 'ML', 'GB', 'FR', 'ES', 'NO']

export function seedTerritories(s: { popularity: number }): string[] | null {
  return s.popularity % 7 === 0 ? AFRICA_EUROPE : null
}

function regionsNote(s: SeedTitle): string {
  return seedTerritories(s) ? 'Available in Africa and Europe' : 'Available worldwide'
}

function toDetail(s: SeedTitle): TitleDetail {
  const { heat, peaks } = buildHeat(s)
  return {
    ...toSummary(s),
    tagline: s.tagline,
    cast: s.cast.map(([name, role]) => ({ person: { slug: personSlug(name), name }, role })),
    crew: s.crew.map(([name, role]) => ({ person: { slug: personSlug(name), name }, role })),
    seasons: buildSeasons(s),
    reaction_heat: heat,
    reaction_peaks: peaks,
    // Every title shares the original sample trailer until real trailers are uploaded.
    trailer: {
      duration_sec: 15,
      sources: [
        { codec: 'h264', url: '/media/trailer/h264/master.m3u8', codecs: 'avc1.42c01e' },
        { codec: 'av1', url: '/media/trailer/av1/master.m3u8', codecs: 'av01.0.05M.08' },
      ],
    },
    availability: {
      regions: regionsNote(s),
      downloads: Boolean(s.downloads),
      clips: Boolean(s.clips),
      drm_required: false,
    },
  }
}

export function personSlug(name: string): string {
  return fold(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

const SUMMARIES = SEED_TITLES.map(toSummary)
const BY_KEY = new Map<string, SeedTitle>()
for (const s of SEED_TITLES) {
  BY_KEY.set(s.slug, s)
  BY_KEY.set(titleId(s.slug), s)
}
const POPULARITY = new Map(SEED_TITLES.map((s) => [s.slug, s.popularity]))

export function allTitles(): readonly TitleSummary[] {
  return SUMMARIES
}

/** Accepts an id or a slug. */
export function findTitle(key: string): TitleDetail | null {
  const s = BY_KEY.get(key)
  return s ? toDetail(s) : null
}

export function findSummary(key: string): TitleSummary | null {
  const s = BY_KEY.get(key)
  return s ? toSummary(s) : null
}

// ---------------------------------------------------------------------------------------------
// Listing with filters, sort and opaque cursor pagination.

export function encodeCursor(offset: number): string {
  return btoa(`o:${offset}`).replace(/=+$/, '')
}

export function decodeCursor(cursor: string | undefined): number | null {
  if (!cursor) return 0
  try {
    const raw = atob(cursor)
    const m = /^o:(\d+)$/.exec(raw)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

export class QueryError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function queryTitles(q: TitleQuery & { ids?: string[] }): Page<TitleSummary> {
  let items = SUMMARIES.filter((t) => {
    if (q.ids && !q.ids.includes(t.id) && !q.ids.includes(t.slug)) return false
    if (q.kind && t.kind !== q.kind) return false
    if (q.genre && !t.genres.some((g) => g.slug === q.genre)) return false
    if (q.country && t.country !== q.country) return false
    if (q.language && !t.audio_languages.includes(q.language)) return false
    if (q.mood && !t.moods.includes(q.mood)) return false
    if (q.subtitles && !t.subtitle_languages.includes(q.subtitles)) return false
    if (q.year_from !== undefined && t.year < q.year_from) return false
    if (q.year_to !== undefined && t.year > q.year_to) return false
    if (q.min_rating !== undefined && t.rating < q.min_rating) return false
    if (q.max_runtime !== undefined && t.runtime_min > q.max_runtime) return false
    return true
  })
  const sort = q.sort ?? 'popular'
  const pop = (t: TitleSummary) => POPULARITY.get(t.slug) ?? 0
  items = [...items].sort((a, b) => {
    switch (sort) {
      case 'newest':
        return b.year - a.year || pop(b) - pop(a)
      case 'rating':
        return b.rating - a.rating || pop(b) - pop(a)
      case 'title':
        return a.title.localeCompare(b.title)
      default:
        return pop(b) - pop(a)
    }
  })
  if (q.ids) {
    // Batch lookups keep the caller's order (e.g. most recently watched first).
    const order = q.ids
    items.sort((a, b) => indexOfEither(order, a.id, a.slug) - indexOfEither(order, b.id, b.slug))
  }
  const offset = decodeCursor(q.cursor)
  if (offset === null) throw new QueryError('INVALID_CURSOR', 'The page cursor is not valid.')
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 50)
  const page = items.slice(offset, offset + limit)
  const next = offset + limit < items.length ? encodeCursor(offset + limit) : null
  return { items: page, next_cursor: next }
}

function indexOfEither(list: string[], a: string, b: string): number {
  const i = list.indexOf(a)
  return i >= 0 ? i : list.indexOf(b)
}

export function facets(): Facets {
  const used = (key: (t: TitleSummary) => string[]) => new Set(SUMMARIES.flatMap(key))
  const genres = used((t) => t.genres.map((g) => g.slug))
  const countries = used((t) => [t.country])
  const languages = used((t) => t.audio_languages)
  const years = SUMMARIES.map((t) => t.year)
  return {
    genres: Object.entries(GENRES)
      .filter(([slug]) => genres.has(slug))
      .map(([slug, name]) => ({ slug, name })),
    countries: Object.entries(COUNTRIES)
      .filter(([code]) => countries.has(code))
      .map(([code, name]) => ({ code, name })),
    languages: Object.entries(LANGUAGES)
      .filter(([code]) => languages.has(code))
      .map(([code, name]) => ({ code, name })),
    moods: Object.entries(MOODS).map(([slug, name]) => ({ slug, name })),
    years: { min: Math.min(...years), max: Math.max(...years) },
  }
}

/** Titles sharing genres, moods or region with the given one, best matches first. */
export function similarTitles(key: string, limit = 12): TitleSummary[] {
  const base = findSummary(key)
  if (!base) return []
  const g = new Set(base.genres.map((x) => x.slug))
  const score = (t: TitleSummary) =>
    t.genres.filter((x) => g.has(x.slug)).length * 3 +
    t.moods.filter((m) => base.moods.includes(m)).length * 2 +
    (t.country === base.country ? 1.5 : 0) +
    (t.kind === base.kind ? 0.5 : 0) +
    (POPULARITY.get(t.slug) ?? 0) / 100
  return SUMMARIES.filter((t) => t.id !== base.id)
    .map((t) => ({ t, s: score(t) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.t)
}

// ---------------------------------------------------------------------------------------------
// Home feed.

const HERO_SLUGS = ['okada-kings', 'rain-on-euljiro', 'lantern-fox-of-kori'] as const
const HERO_BADGES = ['New on Afterglow', 'Trending in Nigeria', 'New episodes weekly']

function pickSlugs(slugs: readonly string[]): TitleSummary[] {
  return slugs.map((slug) => findSummary(slug)).filter((t): t is TitleSummary => t !== null)
}

function collection(slug: string, title: string, filter: (t: TitleSummary) => boolean): Collection {
  const pop = (t: TitleSummary) => POPULARITY.get(t.slug) ?? 0
  return { slug, title, items: SUMMARIES.filter(filter).sort((a, b) => pop(b) - pop(a)) }
}

export function homeFeed(): HomeFeed {
  const hero = pickSlugs(HERO_SLUGS).map((title, i) => ({
    title,
    badge: HERO_BADGES[i] ?? 'Featured',
    watching_now: 800 + Math.floor(rngFor(title.slug, 'watching')() * 9000),
  }))
  const top = queryTitles({ sort: 'popular', limit: 10 }).items
  const momentSlugs = [
    'eko-nights',
    'seoul-night-shift',
    'owambe-season',
    'orbit-fourteen',
    'saffron-rhythm',
    'ancestors-market',
  ]
  const moments: Moment[] = pickSlugs(momentSlugs).map((title) => {
    const rng = rngFor(title.slug, 'moment')
    return {
      id: `mom_${title.slug}`,
      title,
      at_sec: Math.floor((0.2 + rng() * 0.6) * title.runtime_min * 60),
      live_count: 120 + Math.floor(rng() * 4800),
      reaction_level: Math.round((0.35 + rng() * 0.65) * 100) / 100,
    }
  })
  const rows: Collection[] = [
    collection('nollywood-spotlight', 'Nollywood spotlight', (t) => t.country === 'NG'),
    collection(
      'korea-japan-bollywood',
      'Korean, Japanese and Bollywood',
      (t) => ['KR', 'IN'].includes(t.country) || (t.country === 'JP' && t.kind === 'movie'),
    ),
    collection('anime', 'Anime', (t) => t.genres.some((g) => g.slug === 'anime')),
    collection('new-on-afterglow', 'New on Afterglow', (t) => t.is_new),
    collection('african-stories', 'Stories from across Africa', (t) =>
      ['GH', 'KE', 'ZA', 'SN', 'ML'].includes(t.country),
    ),
    collection('documentaries', 'Documentaries worth your evening', (t) =>
      t.genres.some((g) => g.slug === 'documentary'),
    ),
    collection('laugh-tonight', 'Laugh out loud tonight', (t) => t.moods.includes('laughing')),
  ]
  return {
    hero,
    top10: {
      country: HOME_COUNTRY,
      country_name: COUNTRIES[HOME_COUNTRY] ?? HOME_COUNTRY,
      items: top.map((title, i) => ({ rank: i + 1, title })),
    },
    moments,
    rows,
  }
}

// ---------------------------------------------------------------------------------------------
// Reviews.

export function reviewsFor(key: string): Review[] {
  const t = findSummary(key)
  if (!t) return []
  const rng = rngFor(t.slug, 'reviews')
  const count = 3 + Math.floor(rng() * 4)
  return Array.from({ length: count }, (_, i) => {
    const spoiler = i === 2
    const stars = Math.max(3, Math.min(5, Math.round(t.rating + (rng() - 0.5) * 1.6)))
    const lines = REVIEW_LINES[stars] ?? REVIEW_LINES[4] ?? []
    const body = spoiler
      ? (SPOILER_LINES[Math.floor(rng() * SPOILER_LINES.length)] ?? '')
      : (lines[Math.floor(rng() * lines.length)] ?? '')
    return {
      id: `rev_${t.slug}_${i}`,
      author: REVIEWERS[Math.floor(rng() * REVIEWERS.length)] ?? 'Viewer',
      rating: stars,
      body,
      spoiler,
      created_at: new Date(MOCK_NOW - Math.floor(rng() * 60) * 86_400_000).toISOString(),
      helpful_count: Math.floor(rng() * 240),
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Typo-tolerant search over titles, people, genres and moods.

/** Lower-case and strip diacritics, so "Kori" finds "Kōri" and "yoruba" finds "Yorùbá". */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function trigrams(s: string): Set<string> {
  const padded = `  ${s} `
  const out = new Set<string>()
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3))
  return out
}

function similarity(a: string, b: string): number {
  const ta = trigrams(a)
  const tb = trigrams(b)
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared++
  return shared / (ta.size + tb.size - shared)
}

/** Best score of the query against the whole text and each of its words. */
export function matchScore(query: string, text: string): number {
  const q = fold(query).trim()
  const t = fold(text)
  if (!q) return 0
  if (t === q) return 1
  if (t.startsWith(q)) return 0.95
  const words = t.split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((w) => w.startsWith(q))) return 0.9
  if (t.includes(q)) return 0.8
  const best = Math.max(similarity(q, t), ...words.map((w) => similarity(q, w)))
  return best * 0.75
}

const MATCH_THRESHOLD = 0.3

interface PersonEntry {
  slug: string
  name: string
  known_for: string[]
}

const PEOPLE: PersonEntry[] = (() => {
  const map = new Map<string, PersonEntry>()
  for (const s of SEED_TITLES) {
    for (const [name] of [...s.cast, ...s.crew]) {
      const slug = personSlug(name)
      const entry = map.get(slug) ?? { slug, name, known_for: [] }
      if (!entry.known_for.includes(s.title)) entry.known_for.push(s.title)
      map.set(slug, entry)
    }
  }
  return [...map.values()]
})()

export function search(query: string, limit = 20): SearchResults {
  const q = query.trim().slice(0, 100)
  if (!q) return { query: q, items: [], close_matches: false }
  const hits: SearchHit[] = []
  for (const t of SUMMARIES) {
    const score = Math.max(matchScore(q, t.title), matchScore(q, t.artwork.kicker ?? '') * 0.6)
    if (score >= MATCH_THRESHOLD) hits.push({ type: 'title', title: t, score })
  }
  for (const p of PEOPLE) {
    const score = matchScore(q, p.name) * 0.95
    if (score >= MATCH_THRESHOLD)
      hits.push({
        type: 'person',
        person: { slug: p.slug, name: p.name },
        known_for: p.known_for,
        score,
      })
  }
  for (const [slug, name] of Object.entries(GENRES)) {
    const score = matchScore(q, name) * 0.97
    if (score >= MATCH_THRESHOLD) hits.push({ type: 'genre', genre: { slug, name }, score })
  }
  for (const [slug, name] of Object.entries(MOODS)) {
    const score = matchScore(q, name) * 0.96
    if (score >= MATCH_THRESHOLD) hits.push({ type: 'mood', mood: { slug, name }, score })
  }
  // A strong person match also returns their titles, just below the person.
  for (const hit of [...hits]) {
    if (hit.type !== 'person' || hit.score < 0.8) continue
    for (const t of titlesWithPerson(hit.person.slug)) {
      if (!hits.some((h) => h.type === 'title' && h.title.id === t.id)) {
        hits.push({ type: 'title', title: t, score: hit.score - 0.01 })
      }
    }
  }
  hits.sort((a, b) => b.score - a.score)
  const exact = hits.some((h) => h.score >= 0.8)
  return { query: q, items: hits.slice(0, limit), close_matches: hits.length > 0 && !exact }
}

/** Titles a person appears in, for search results that open a person. */
export function titlesWithPerson(slug: string): TitleSummary[] {
  return SEED_TITLES.filter((s) =>
    [...s.cast, ...s.crew].some(([n]) => personSlug(n) === slug),
  ).map(toSummary)
}

export const POPULAR_SEARCHES = [
  'Okada Kings',
  'Anime',
  'Seoul Night Shift',
  'Comedy',
  'Documentary',
  'Saffron Rhythm',
]

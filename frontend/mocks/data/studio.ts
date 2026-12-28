// Mock Studio (spec 8.16). The rules the API keeps (Increments 5–8, 11):
// - every route needs a staff role; admins do everything, editors edit the catalogue and
//   collections, moderators work the moderation queue, creators see only their own submissions;
// - uploads go straight to object storage with presigned multipart URLs: the API only signs
//   parts and records them (here MSW stands in for the bucket, so bytes never reach the API
//   module);
// - completing an upload is idempotent (Idempotency-Key) and starts processing:
//   probe → H.264 ladder (posters, audio, video; publishable) → AV1 ladder → ready (D-071);
// - publishing needs rights with a valid licence window and at least one territory, and a
//   processed video;
// - every change is written to the audit log.
// Studio edits live here; the public catalogue stays the original seed data until the real
// catalogue API (Increment 5) reads published titles (D-047).
import { liveRoles } from '@/mocks/identity'
import type {
  AuditEntry,
  JobStage,
  LadderRung,
  ModerationReport,
  ProcessingJob,
  ProducerDashboard,
  RenditionProgress,
  StudioCollection,
  StudioOverview,
  StudioRole,
  StudioSubtitleDetail,
  StudioSubtitles,
  StudioSubtitleTrack,
  StudioTitle,
  StudioUser,
  SubtitleCue,
  ExpiringLicence,
  LicenceType,
  TitleRights,
  TitleStatus,
  UploadSession,
} from '../../lib/api/types.ts'
import { listAccountUsers, registerAccountData, viewer } from './accounts.ts'
import { allTitles, findTitle, homeFeed, seedTerritories } from './catalogue.ts'
import { SEED_TITLES } from './seed.ts'
import { reportsQueue, resolveReport } from './community.ts'
import { rngFor } from '../../lib/art/random.ts'
import { MockError } from './errors.ts'
import * as cueRules from './subtitles.ts'

// v2: rights carry the licence record, window and per-territory age ratings (Increment 5).
const STORAGE_KEY = 'afterglow:mock-studio:v2'
export const PART_SIZE = 8 * 1024 * 1024
let partSize = PART_SIZE
/** Tests use small parts: jsdom's Blob is slow with megabytes. */
export function setStudioPartSize(bytes: number | null) {
  partSize = bytes ?? PART_SIZE
}
export const MAX_UPLOAD_BYTES = 50 * 1024 ** 3
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/x-matroska', 'video/webm']
// The mock runs the whole pipeline on a clock for previews; the live encoder (D-071) runs the
// same stages, rendition by rendition.
const STAGE_SECONDS: Record<'probe' | 'waiting' | 'h264' | 'av1', number> = {
  probe: 3,
  waiting: 2,
  h264: 12,
  av1: 15,
}
const STAGES = ['probe', 'waiting', 'h264', 'av1'] as const
/** A creator's storage quota (D-070; UPLOAD_QUOTA_BYTES on the live API). */
export const UPLOAD_QUOTA_BYTES = 50 * 1024 ** 3
const RIGHTS_BASES = ['owner', 'licensed']
const LADDER_HEIGHTS = [240, 360, 480, 720, 1080]
const AGE_RATINGS = ['All', '10+', '13+', '16+', '18+']

interface StoredJob extends Omit<
  ProcessingJob,
  'stage' | 'progress' | 'renditions' | 'published' | 'subtitles'
> {
  /** When processing (re)started; stages follow from the clock. */
  started_at: number | null
  failed_stage: JobStage | null
}

interface StoredUpload extends Omit<UploadSession, 'parts'> {
  parts: { number: number; etag: string | null; sha256: string | null }[]
  status: 'open' | 'completed' | 'aborted'
  rights_basis: string
  file: ProcessingJob['file']
  idempotency_key: string | null
  user_id: string
}

/** A subtitle track (D-073). An auto track's run follows the mock clock, as its job does. */
interface StoredTrack extends Omit<StudioSubtitleDetail, 'status' | 'progress'> {
  title_id: string
  asset_id: string
  status: StudioSubtitleDetail['status']
  progress: number
  /** Auto tracks: the job it was planned with (null for the sample media's). */
  job_id: string | null
}

interface Db {
  titles: StudioTitle[]
  seeded: boolean
  roles: Record<string, StudioRole[]>
  jobs: StoredJob[]
  uploads: StoredUpload[]
  collections: StudioCollection[]
  tracks: StoredTrack[]
  audit: AuditEntry[]
}

const empty = (): Db => ({
  titles: [],
  seeded: false,
  roles: {},
  jobs: [],
  uploads: [],
  collections: [],
  tracks: [],
  audit: [],
})
let memory: Db | null = null
function load(): Db {
  try {
    if (typeof localStorage === 'undefined') return (memory ??= empty())
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Db>) } : empty()
  } catch {
    return empty()
  }
}
function save(db: Db) {
  try {
    if (typeof localStorage === 'undefined') memory = db
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(db))
  } catch {
    memory = db
  }
}
export function resetStudio() {
  memory = null
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // No storage.
  }
}

/** Test clock for processing stages. */
let clock = () => Date.now()
export function setStudioClock(fn: (() => number) | null) {
  clock = fn ?? (() => Date.now())
}
const iso = (ms: number) => new Date(ms).toISOString()
const newId = (p: string) => `${p}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

// ---- Seed and access ----------------------------------------------------------------------------

const LICENCE_TYPES: LicenceType[] = ['direct_non_exclusive', 'direct_exclusive']
const DAY_MS = 86_400_000

/** The seed's licence record, as the real API's seed command writes it (D-088). */
function rightsFor(id: string): TitleRights {
  const t = findTitle(id)!
  const territories = seedTerritories(
    SEED_TITLES.find((x) => x.slug === t.slug) ?? { popularity: 1 },
  )
  return {
    licence_type: 'direct_non_exclusive',
    licence_source: "Original placeholder title made for Afterglow's preview catalogue",
    licence_proof_url:
      'https://github.com/HenryTech12/after-glow/blob/main/frontend/mocks/data/seed.ts',
    owner: 'Afterglow (original placeholder seed)',
    starts_at: '2026-01-01T00:00:00Z',
    ends_at: '2029-01-01T00:00:00Z',
    territory_mode: territories ? 'allow' : 'deny',
    territories: territories ? [...territories].sort() : [],
    tier: 'free',
    drm_required: false,
    downloads: t.downloads_allowed,
    clips: t.clips_allowed,
    live_commentary: false,
    guest_playback: t.guest_playback_allowed,
    translation: t.auto_translate,
    age_ratings: [],
  }
}

function seed(db: Db) {
  if (db.seeded) return
  db.seeded = true
  const t0 = clock()
  for (const s of allTitles()) {
    const t = findTitle(s.id)!
    db.titles.push({
      id: t.id,
      slug: t.slug,
      title: t.title,
      kind: t.kind,
      status: 'published',
      publish_at: null,
      year: t.year,
      runtime_min: t.runtime_min,
      age_rating: t.age_rating,
      tagline: t.tagline,
      synopsis: t.synopsis,
      genres: t.genres.map((g) => g.slug),
      country: t.country,
      original_language: t.original_language,
      audio_languages: t.audio_languages,
      subtitle_languages: t.subtitle_languages,
      markers: { intro: [0, 8], recap: null, credits_start: Math.max(0, t.runtime_min * 60 - 300) },
      seasons: t.seasons.map((se) => ({
        number: se.number,
        // Seeded episodes are out and play the sample stream (D-079).
        episodes: se.episodes.map((e) => ({
          id: e.id,
          number: e.number,
          title: e.title,
          runtime_min: e.runtime_min,
          markers: { ...NO_MARKERS },
          status: e.releases_at ? ('scheduled' as const) : ('published' as const),
          publish_at: e.releases_at ?? null,
          video: 'ready' as const,
          job_id: null,
          duration_sec: null,
        })),
      })),
      cast: t.cast.map((c) => ({ name: c.person.name, role: c.role })),
      crew: t.crew.map((c) => ({ name: c.person.name, role: c.role })),
      rights: rightsFor(t.id),
      artwork: t.artwork,
      job_id: null,
      created_by: 'seed',
      submitted_by: null,
      review_note: null,
      updated_at: iso(t0 - 30 * 86_400_000),
      publish_blockers: [],
    })
  }
  const feed = homeFeed()
  db.collections.push({
    id: 'col_hero',
    kind: 'hero',
    title: 'Home hero',
    title_ids: feed.hero.map((h) => h.title.id),
    starts_at: null,
    ends_at: null,
  })
  for (const r of feed.rows) {
    db.collections.push({
      id: `col_${r.slug}`,
      kind: 'row',
      title: r.title,
      title_ids: r.items.map((i) => i.id),
      starts_at: null,
      ends_at: null,
    })
  }
}

type Actor = { id: string; name: string; roles: StudioRole[] }

function actor(db: Db): Actor {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to use Studio.')
  const roles = liveRoles() ?? db.roles[v.user.id] ?? []
  if (!roles.length)
    throw new MockError(403, 'STUDIO_FORBIDDEN', 'Studio is for staff and creators.')
  return { id: v.user.id, name: v.user.display_name, roles }
}
function need(a: Actor, ...roles: StudioRole[]) {
  if (a.roles.includes('admin') || roles.some((r) => a.roles.includes(r))) return
  throw new MockError(403, 'STUDIO_FORBIDDEN', 'Your role can’t do that.')
}
function audit(db: Db, a: Actor, action: string, target: string) {
  db.audit.unshift({ id: newId('aud'), at: iso(clock()), actor: a.name, action, target })
  db.audit = db.audit.slice(0, 500)
}
function run<T>(fn: (db: Db, a: Actor) => T): T {
  const db = load()
  seed(db)
  const a = actor(db)
  const out = fn(db, a)
  const at = clock()
  for (const t of db.titles) t.publish_blockers = blockers(db, t, at)
  save(db)
  return out
}

/** Refuses the call unless the viewer holds `role` (or admin); records the action if named. */
export function requireStudioRole(role: StudioRole, action?: string, target?: string): void {
  run((db, a) => {
    need(a, role)
    if (action) audit(db, a, action, target ?? '')
  })
}

/** The viewer's Studio roles (empty for everyone else). */
export function myStudioRoles(): { roles: StudioRole[] } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to use Studio.')
  return { roles: load().roles[v.user.id] ?? [] }
}

/**
 * Preview only (mock mode): gives this account a Studio role so the preview can be explored.
 * The real API grants roles through an admin, and requires MFA for staff roles (spec 13).
 */
export function grantPreviewRole(role: unknown): { roles: StudioRole[] } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to use Studio.')
  if (role !== 'admin' && role !== 'creator') {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose admin or creator.')
  }
  const db = load()
  seed(db)
  db.roles[v.user.id] = [...new Set<StudioRole>([...(db.roles[v.user.id] ?? []), role])]
  db.audit.unshift({
    id: newId('aud'),
    at: iso(clock()),
    actor: v.user.display_name,
    action: `preview role granted: ${role}`,
    target: v.user.email,
  })
  save(db)
  return { roles: db.roles[v.user.id]! }
}

// ---- Titles -------------------------------------------------------------------------------------

const isStaffActor = (a: Actor) => a.roles.some((r) => r !== 'creator')
function visible(a: Actor, t: StudioTitle) {
  return isStaffActor(a) || t.submitted_by === a.id
}
const NO_MARKERS = { intro: null, recap: null, credits_start: null }

/** Episodes as the API reports them (D-079): each one's cut from its latest job (ready once
 * one has published, kept while a replacement processes), and a scheduled episode whose time
 * has passed shown as out (the scheduler's work). */
function refresh(db: Db, t: StudioTitle): StudioTitle {
  const now = clock()
  for (const se of t.seasons) {
    for (const e of se.episodes) {
      if (e.status === 'scheduled' && e.publish_at && Date.parse(e.publish_at) <= now) {
        e.status = 'published'
        e.publish_at = null
      }
      const job = e.job_id ? db.jobs.find((j) => j.id === e.job_id) : undefined
      if (!job) continue
      const view = jobView(job)
      if (view.published) e.video = 'ready'
      else if (e.video !== 'ready') e.video = view.stage === 'failed' ? 'failed' : 'processing'
      if (view.published) e.duration_sec = job.file.duration_sec
    }
  }
  return t
}

function findStudioTitle(db: Db, a: Actor, id: string): StudioTitle {
  const t = db.titles.find((x) => x.id === id || x.slug === id)
  if (!t || !visible(a, t)) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  return refresh(db, t)
}
function canEdit(a: Actor, t: StudioTitle) {
  if (a.roles.includes('admin') || a.roles.includes('editor')) return
  if (
    a.roles.includes('creator') &&
    t.submitted_by === a.id &&
    (t.status === 'draft' || t.status === 'in_review')
  )
    return
  throw new MockError(403, 'STUDIO_FORBIDDEN', 'Your role can’t edit this title.')
}

export function overview(): StudioOverview {
  return run((db, a) => {
    const titles = db.titles.filter((t) => visible(a, t))
    return {
      titles: titles.length,
      published: titles.filter((t) => t.status === 'published').length,
      in_review: titles.filter((t) => t.status === 'in_review').length,
      processing: db.jobs.filter((j) => {
        const s = jobView(j).stage
        return s !== 'ready' && s !== 'failed' && titles.some((t) => t.id === j.title_id)
      }).length,
      open_reports: a.roles.some((r) => r === 'admin' || r === 'moderator')
        ? reportsQueue().filter((r) => r.status === 'open').length
        : 0,
      users: a.roles.includes('admin') ? listAccountUsers().length : 0,
      // Seeded figures for the preview; the real numbers come from watch history (Increment 8).
      analytics: titles
        .filter((t) => (isStaffActor(a) ? t.status === 'published' : t.submitted_by === a.id))
        .map((t) => {
          const rng = rngFor(t.slug, 'analytics')
          const live = t.status === 'published'
          return {
            title_id: t.id,
            title: t.title,
            status: t.status,
            plays_7d: live ? 200 + Math.floor(rng() * 12_000) : 0,
            avg_completion: live ? Math.round((0.35 + rng() * 0.55) * 100) / 100 : 0,
          }
        })
        .sort((x, y) => y.plays_7d - x.plays_7d)
        .slice(0, 10),
    }
  })
}

const EMOJI = ['😂', '😮', '😢', '🔥', '❤️', '😱']

/** Made-up audience places for demos: country, city (none: a country with no city), weight %. */
const DEMO_PLACES: [string, string | null, number][] = [
  ['NG', 'Lagos', 34],
  ['NG', 'Abuja', 12],
  ['NG', 'Port Harcourt', 8],
  ['NG', 'Ibadan', 6],
  ['NG', 'Kano', 4],
  ['GH', 'Accra', 9],
  ['GB', 'London', 10],
  ['US', 'Houston', 6],
  ['KE', 'Nairobi', 5],
  ['ZA', 'Johannesburg', 3],
  ['CA', null, 3],
]
const COUNTRY_NAMES: Record<string, string> = {
  NG: 'Nigeria',
  GH: 'Ghana',
  GB: 'United Kingdom',
  US: 'United States',
  KE: 'Kenya',
  ZA: 'South Africa',
  CA: 'Canada',
}

/** The producer dashboard (D-090). The preview has no real viewing, so every figure here is
 * made up and labelled demo, as the real API's seeded demo figures are. */
export function dashboard(days: number): ProducerDashboard {
  if (![7, 28, 90].includes(days)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose 7, 28 or 90 days.')
  }
  return run((db, a) => {
    if (!a.roles.some((r) => ['admin', 'editor', 'moderator', 'creator'].includes(r))) {
      throw new MockError(403, 'STUDIO_FORBIDDEN', 'Your role can’t do that.')
    }
    const staff = isStaffActor(a)
    const mine = db.titles
      .filter((t) => t.status === 'published' && (staff || t.submitted_by === a.id))
      .slice(0, staff ? 6 : 20)
    // Days in Africa/Lagos (UTC+1, no daylight saving), the default producer time zone.
    const today = new Date(Date.now() + 3600_000)
    const dayKey = (i: number) =>
      new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i))
        .toISOString()
        .slice(0, 10)
    const daily = Array.from({ length: days }, (_, k) => ({
      day: dayKey(days - 1 - k),
      views: 0,
      watch_seconds: 0,
    }))
    const titles = mine.map((t) => {
      const rng = rngFor(t.slug, 'dashboard')
      const base = 40 + rng() * 400
      const runtime = Math.max(60, t.runtime_min * 60)
      let plays = 0
      let views = 0
      let seconds = 0
      daily.forEach((d, k) => {
        const trend = 0.55 + (0.45 * (90 - (days - 1 - k))) / 90
        const p = Math.floor(base * trend * (0.8 + rng() * 0.4))
        const v = Math.floor(p * (0.55 + rng() * 0.25))
        const s = Math.round(v * runtime * (0.4 + rng() * 0.45))
        plays += p
        views += v
        seconds += s
        d.views += v
        d.watch_seconds += s
      })
      // A falling retention curve: early drop-off, a slow middle, a dip at the credits.
      const retention: number[] = []
      let share = 1
      for (let i = 0; i < 20; i++) {
        retention.push(Math.round(share * 10_000) / 10_000)
        share -= i < 3 ? 0.06 + rng() * 0.05 : 0.008 + rng() * 0.02
        if (i >= 17) share -= 0.04 + rng() * 0.04
        share = Math.max(0, share)
      }
      return {
        title_id: t.id,
        title: t.title,
        status: t.status,
        plays,
        views,
        watch_seconds: seconds,
        completion_rate: views > 0 ? (retention[18] ?? 0) : null,
        retention,
      }
    })
    titles.sort((x, y) => y.watch_seconds - x.watch_seconds)
    const viewed = titles.reduce((n, t) => n + t.views, 0)
    const cities = DEMO_PLACES.map(([country, city, w]) => ({
      city,
      country,
      views: Math.round((viewed * w) / 100),
    }))
    const byCountry = new Map<string, number>()
    for (const c of cities) byCountry.set(c.country, (byCountry.get(c.country) ?? 0) + c.views)
    const places = {
      countries: [...byCountry]
        .map(([country, views]) => ({ country, name: COUNTRY_NAMES[country] ?? country, views }))
        .sort((x, y) => y.views - x.views),
      cities: cities.filter((c) => c.city && c.views >= 5).map((c) => ({ ...c, city: c.city! })),
      other_city_views: cities
        .filter((c) => !c.city || c.views < 5)
        .reduce((n, c) => n + c.views, 0),
    }
    const scenes = mine
      .flatMap((t) => {
        const rng = rngFor(t.slug, 'scenes')
        const runtime = Math.max(60, t.runtime_min * 60)
        return [0, 1, 2].map(() => {
          const start = Math.floor((rng() * (runtime - 10)) / 10) * 10
          return {
            title_id: t.id,
            title: t.title,
            episode_id: null,
            episode_label: null,
            start_sec: start,
            end_sec: start + 10,
            // Spread over 90 days: a shorter period shows its share.
            reactions: Math.max(1, Math.round(((200 + rng() * 4000) * days) / 90)),
            emoji: EMOJI[Math.floor(rng() * EMOJI.length)] ?? '🔥',
          }
        })
      })
      .sort((x, y) => y.reactions - x.reactions)
      .slice(0, 5)
    const watch = titles.reduce((n, t) => n + t.watch_seconds, 0)
    return {
      source: 'demo',
      scope: staff ? 'all' : 'own',
      days,
      timezone: 'Africa/Lagos',
      since: dayKey(days - 1),
      until: dayKey(0),
      totals: {
        plays: titles.reduce((n, t) => n + t.plays, 0),
        views: titles.reduce((n, t) => n + t.views, 0),
        watch_seconds: watch,
      },
      earnings: { amount_kobo: Math.round((watch / 3600) * 4500), currency: 'NGN' },
      daily,
      titles: titles.slice(0, 20),
      places,
      scenes,
    }
  })
}

export function listStudioTitles(q: { q?: string; status?: string }): { items: StudioTitle[] } {
  return run((db, a) => {
    const term = (q.q ?? '').trim().toLowerCase()
    return {
      items: db.titles
        .filter((t) => visible(a, t))
        .map((t) => refresh(db, t))
        .filter((t) => !term || t.title.toLowerCase().includes(term))
        .filter((t) => !q.status || t.status === q.status)
        .sort((x, y) => y.updated_at.localeCompare(x.updated_at)),
    }
  })
}

export function getStudioTitle(id: string): StudioTitle {
  return run((db, a) => findStudioTitle(db, a, id))
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)

export function createStudioTitle(body: Record<string, unknown>): StudioTitle {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (title.length < 2 || title.length > 120)
      throw new MockError(422, 'VALIDATION_ERROR', 'Give the title a name.')
    const kind = body.kind === 'series' ? 'series' : 'movie'
    let slug = slugify(title) || 'untitled'
    while (db.titles.some((t) => t.slug === slug))
      slug = `${slug}-${Math.floor(Math.random() * 900 + 100)}`
    const creator = !a.roles.some((r) => r !== 'creator')
    const now = clock()
    const t: StudioTitle = {
      id: newId('ttl'),
      slug,
      title,
      kind,
      status: 'draft',
      publish_at: null,
      year: new Date(now).getUTCFullYear(),
      runtime_min: 90,
      age_rating: '13+',
      tagline: '',
      synopsis: '',
      genres: [],
      country: 'NG',
      original_language: 'en',
      audio_languages: ['en'],
      subtitle_languages: [],
      markers: { intro: null, recap: null, credits_start: null },
      seasons: kind === 'series' ? [{ number: 1, episodes: [] }] : [],
      cast: [],
      crew: [],
      rights: {
        ...rightsFor(allTitles()[0]!.id),
        licence_type: null,
        licence_source: '',
        licence_proof_url: '',
        owner: creator ? a.name : '',
        starts_at: iso(new Date(now).setUTCHours(0, 0, 0, 0)),
        ends_at: iso(new Date(now).setUTCHours(0, 0, 0, 0) + 730 * DAY_MS),
        territory_mode: 'allow',
        territories: [],
        downloads: false,
        clips: false,
        guest_playback: false,
      },
      artwork: { key: slug, scene: 'hills' },
      job_id: null,
      created_by: a.id,
      submitted_by: creator ? a.id : null,
      review_note: null,
      updated_at: iso(now),
      publish_blockers: [],
    }
    db.titles.push(t)
    audit(db, a, 'title created', t.title)
    return t
  })
}

function validateMeta(t: StudioTitle) {
  if (!t.title.trim()) throw new MockError(422, 'VALIDATION_ERROR', 'The title needs a name.')
  if (t.year < 1900 || t.year > 2100)
    throw new MockError(422, 'VALIDATION_ERROR', 'Enter a year between 1900 and 2100.')
  if (t.runtime_min < 1 || t.runtime_min > 600)
    throw new MockError(422, 'VALIDATION_ERROR', 'Running time is 1 to 600 minutes.')
  if (!AGE_RATINGS.includes(t.age_rating))
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose an age rating.')
  if (!/^[a-z0-9-]{1,40}$/.test(t.artwork.key)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Artwork key is letters, digits and dashes.')
  }
  for (const p of [...t.cast, ...t.crew]) {
    if (!p.name?.trim() || !p.role?.trim()) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Every credit needs a name and a role.')
    }
  }
  for (const se of t.seasons) {
    for (const e of se.episodes) {
      if (!e.title?.trim() || !(e.runtime_min > 0)) {
        throw new MockError(
          422,
          'VALIDATION_ERROR',
          'Every episode needs a title and a running time.',
        )
      }
      checkMarkers(e.markers ?? NO_MARKERS, e.runtime_min)
    }
  }
  if (t.synopsis.length > 1000)
    throw new MockError(422, 'VALIDATION_ERROR', 'Keep the synopsis under 1,000 characters.')
  checkMarkers(t.markers, t.runtime_min)
}

function checkMarkers(markers: StudioTitle['markers'], runtimeMin: number) {
  const secs = runtimeMin * 60
  for (const key of ['intro', 'recap'] as const) {
    const m = markers[key]
    if (m && (m[0] < 0 || m[1] <= m[0] || m[1] > secs)) {
      throw new MockError(
        422,
        'VALIDATION_ERROR',
        `The ${key} marker must end after it starts, inside the running time.`,
      )
    }
  }
  if (
    markers.credits_start !== null &&
    (markers.credits_start < 0 || markers.credits_start > secs)
  ) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Credits must start inside the running time.')
  }
}

/** Seasons edited in place, as the API does (D-079): an episode keeps its id, release and
 * cut; a new one starts as a draft; an episode with an upload is not removed. */
function mergeSeasons(
  db: Db,
  t: StudioTitle,
  sent: StudioTitle['seasons'],
): StudioTitle['seasons'] {
  if (t.kind !== 'series' && sent.length)
    throw new MockError(422, 'VALIDATION_ERROR', 'Only series have seasons.')
  const old = new Map(t.seasons.flatMap((se) => se.episodes.map((e) => [e.id, e] as const)))
  const ids = sent.flatMap((se) => se.episodes.map((e) => e.id)).filter((id) => old.has(id))
  if (new Set(ids).size !== ids.length)
    throw new MockError(422, 'VALIDATION_ERROR', 'An episode can only be listed once.')
  for (const [id, e] of old) {
    if (!ids.includes(id) && (e.job_id || db.uploads.some((u) => u.episode_id === id))) {
      throw new MockError(
        409,
        'STATUS_CONFLICT',
        `“${e.title}” has a video, so it can’t be removed. Set it back to draft to hide it.`,
      )
    }
  }
  return sent.map((se) => ({
    number: se.number,
    episodes: se.episodes.map((e) => {
      const kept = old.get(e.id)
      const base = kept ?? {
        id: newId('ep'),
        status: 'draft' as const,
        publish_at: null,
        video: 'none' as const,
        job_id: null,
        duration_sec: null,
        markers: { ...NO_MARKERS },
      }
      return {
        ...base,
        number: e.number,
        title: String(e.title ?? '').trim(),
        runtime_min: e.runtime_min,
        markers: e.markers ?? base.markers ?? { ...NO_MARKERS },
      }
    }),
  }))
}

const EDITABLE = [
  'title',
  'year',
  'runtime_min',
  'age_rating',
  'tagline',
  'synopsis',
  'genres',
  'country',
  'original_language',
  'audio_languages',
  'subtitle_languages',
  'markers',
  'seasons',
  'cast',
  'crew',
  'artwork',
] as const

export function updateStudioTitle(id: string, body: Record<string, unknown>): StudioTitle {
  return run((db, a) => {
    const t = findStudioTitle(db, a, id)
    canEdit(a, t)
    const next = { ...t } as StudioTitle & Record<string, unknown>
    for (const k of EDITABLE) if (body[k] !== undefined) next[k] = body[k] as never
    if (Array.isArray(body.seasons)) {
      for (const se of body.seasons as StudioTitle['seasons']) {
        const numbers = se.episodes.map((e) => e.number)
        if (new Set(numbers).size !== numbers.length)
          throw new MockError(
            422,
            'VALIDATION_ERROR',
            'Each episode in a season needs its own number.',
          )
      }
    }
    validateMeta(next)
    if (Array.isArray(body.seasons))
      next.seasons = mergeSeasons(db, t, body.seasons as StudioTitle['seasons'])
    Object.assign(t, next, { updated_at: iso(clock()) })
    audit(db, a, 'metadata edited', t.title)
    return t
  })
}

export function updateRights(id: string, body: Record<string, unknown>): StudioTitle {
  return run((db, a) => {
    need(a, 'editor')
    const t = findStudioTitle(db, a, id)
    const r = { ...t.rights, ...(body as Partial<TitleRights>) }
    if (r.licence_type !== null && !LICENCE_TYPES.includes(r.licence_type)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Choose a licence type.')
    }
    const proof = r.licence_proof_url.trim()
    if (proof && !/^https?:\/\/\S+$/i.test(proof)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Enter a link that starts with https://')
    }
    if (!(Date.parse(r.ends_at) > Date.parse(r.starts_at))) {
      throw new MockError(422, 'VALIDATION_ERROR', 'The licence must end after it starts.')
    }
    if (!['allow', 'deny'].includes(r.territory_mode) || !Array.isArray(r.territories)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Choose territories.')
    }
    const codes = r.territories.map((c) => c.trim().toUpperCase())
    if (codes.some((c) => !/^[A-Z]{2}$/.test(c))) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Use two-letter country codes, like NG or GB.')
    }
    const ratings = (r.age_ratings ?? []).map((x) => ({
      ...x,
      territory: x.territory.toUpperCase(),
    }))
    if (
      ratings.some(
        (x) =>
          !/^[A-Z]{2}$/.test(x.territory) || !x.label.trim() || x.min_age < 0 || x.min_age > 21,
      )
    ) {
      throw new MockError(
        422,
        'VALIDATION_ERROR',
        'Give each age rating a country, a label and an age from 0 to 21.',
      )
    }
    if (new Set(ratings.map((x) => x.territory)).size !== ratings.length) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Give each territory one age rating.')
    }
    t.rights = {
      ...r,
      licence_source: r.licence_source.trim(),
      licence_proof_url: proof,
      owner: r.owner.trim(),
      territories: [...new Set(codes)].sort(),
      age_ratings: ratings.sort((x, y) => x.territory.localeCompare(y.territory)),
      tier: 'free',
    }
    t.updated_at = iso(clock())
    audit(db, a, 'rights edited', t.title)
    return t
  })
}

/** What stops a title from publishing, as the real API words it. */
function blockers(db: Db, t: StudioTitle, at: number): string[] {
  const r = t.rights
  const missing: string[] = []
  if (!r.licence_type) missing.push('Licence type')
  if (!r.licence_source.trim()) missing.push('Licence source')
  if (!r.licence_proof_url.trim()) missing.push('Proof of licence')
  if (!r.owner.trim()) missing.push('Rights owner')
  if (!(Date.parse(r.ends_at) > at)) missing.push('A licence that has not ended')
  if (r.territory_mode === 'allow' && r.territories.length === 0)
    missing.push('At least one allowed territory')
  if (!videoReady(db, t)) missing.push('Processed video (upload it and wait for the H.264 ladder)')
  return missing
}

function videoReady(db: Db, t: StudioTitle): boolean {
  if (t.created_by === 'seed') return true
  // A series has video from its first episode with a ready cut (D-079).
  if (t.kind === 'series')
    return refresh(db, t).seasons.some((se) => se.episodes.some((e) => e.video === 'ready'))
  const job = t.job_id ? db.jobs.find((j) => j.id === t.job_id) : null
  // Published once posters, audio and H.264 up to 720p are done; 1080p and AV1 follow (D-072).
  return job ? jobView(job).published : false
}

function publishable(db: Db, t: StudioTitle, at: number) {
  const missing = blockers(db, t, at)
  const rights = missing.filter((m) => !m.startsWith('Processed video'))
  if (rights.length) {
    throw new MockError(422, 'RIGHTS_INVALID', `Before publishing, add: ${rights.join(', ')}.`, {
      missing: rights,
    })
  }
  if (missing.length) {
    throw new MockError(
      422,
      'VIDEO_NOT_READY',
      'Upload the video and wait for the H.264 ladder first.',
    )
  }
}

/** Titles whose licence ends within `days` (30 by default), soonest first. */
export function expiringLicences(days = 30): { items: ExpiringLicence[] } {
  return run((db, a) => {
    const at = clock()
    return {
      items: db.titles
        .filter((t) => visible(a, t))
        .filter((t) => {
          const end = Date.parse(t.rights.ends_at)
          return end > at && end <= at + days * DAY_MS
        })
        .sort(
          (x, y) => x.rights.ends_at.localeCompare(y.rights.ends_at) || x.id.localeCompare(y.id),
        )
        .map((t) => ({
          title_id: t.id,
          title: t.title,
          status: t.status,
          ends_at: t.rights.ends_at,
          days_left: Math.max(0, Math.floor((Date.parse(t.rights.ends_at) - at) / DAY_MS)),
        })),
    }
  })
}

export function setStatus(id: string, body: Record<string, unknown>): StudioTitle {
  return run((db, a) => {
    const t = findStudioTitle(db, a, id)
    const to = body.status as TitleStatus
    const now = clock()
    if (to === 'in_review') {
      canEdit(a, t)
      if (t.status !== 'draft')
        throw new MockError(409, 'STATUS_CONFLICT', 'Only drafts go to review.')
      t.status = 'in_review'
      t.review_note = null
    } else if (to === 'draft') {
      if (t.submitted_by === a.id && t.status === 'in_review') {
        t.status = 'draft'
      } else {
        need(a, 'editor')
        t.status = 'draft'
        t.review_note = typeof body.note === 'string' ? body.note.slice(0, 500) : null
      }
    } else if (to === 'published' || to === 'scheduled') {
      need(a, 'editor')
      if (t.status !== 'in_review' && t.status !== 'draft' && t.status !== 'scheduled') {
        throw new MockError(409, 'STATUS_CONFLICT', 'This title is already published.')
      }
      publishable(db, t, now)
      if (to === 'scheduled') {
        const at = typeof body.publish_at === 'string' ? Date.parse(body.publish_at) : NaN
        if (!(at > now))
          throw new MockError(422, 'VALIDATION_ERROR', 'Schedule a time in the future.')
        t.publish_at = iso(at)
      } else t.publish_at = null
      t.status = to
    } else throw new MockError(422, 'VALIDATION_ERROR', 'Unknown status.')
    t.updated_at = iso(now)
    audit(db, a, `status → ${t.status}`, t.title)
    return t
  })
}

/** An episode's release (D-079): on a title viewers can see, editors only; on one not out
 * yet, whoever edits it. Released only once its own cut is ready. */
export function releaseEpisode(
  id: string,
  episodeId: string,
  body: Record<string, unknown>,
): StudioTitle {
  return run((db, a) => {
    const t = findStudioTitle(db, a, id)
    if (t.status === 'published' || t.status === 'scheduled') need(a, 'editor')
    else canEdit(a, t)
    const e = t.seasons.flatMap((se) => se.episodes).find((x) => x.id === episodeId)
    if (!e) throw new MockError(404, 'EPISODE_NOT_FOUND', 'We could not find that episode.')
    const to = body.status
    if (to !== 'draft' && to !== 'scheduled' && to !== 'published')
      throw new MockError(422, 'VALIDATION_ERROR', 'Unknown status.')
    const now = clock()
    if (to !== 'draft' && e.video !== 'ready') {
      throw new MockError(
        422,
        'VIDEO_NOT_READY',
        'Upload this episode’s video and wait for the H.264 ladder first.',
      )
    }
    if (to === 'scheduled') {
      const at = typeof body.publish_at === 'string' ? Date.parse(body.publish_at) : NaN
      if (!(at > now))
        throw new MockError(422, 'VALIDATION_ERROR', 'Schedule a time in the future.')
      e.publish_at = iso(at)
    } else e.publish_at = null
    e.status = to
    t.updated_at = iso(now)
    audit(db, a, `episode ${e.title} → ${to}`, t.title)
    return t
  })
}

export function deleteStudioTitle(id: string): void {
  run((db, a) => {
    const t = findStudioTitle(db, a, id)
    if (t.status === 'published')
      throw new MockError(409, 'STATUS_CONFLICT', 'Unpublish a title before deleting it.')
    if (t.submitted_by !== a.id) need(a, 'editor')
    db.titles = db.titles.filter((x) => x.id !== id)
    audit(db, a, 'title deleted', t.title)
  })
}

// ---- Uploads and processing ---------------------------------------------------------------------

const even = (x: number) => Math.max(2, Math.round(x / 2) * 2)

/**
 * The per-title ladder, as the encoder plans it (D-071): each rung fits a 16:9 box of its
 * height, never above the source's own size; a source between rungs tops out at its own size
 * when that is clearly bigger than the rung below.
 */
export function ladderFor(width: number, height: number): LadderRung[] {
  const caps: Record<number, number> = { 240: 400, 360: 700, 480: 1200, 720: 2500, 1080: 4500 }
  const sizes: { rung: number; width: number; height: number }[] = []
  for (const rung of LADDER_HEIGHTS) {
    const scale = Math.min((rung * 16) / 9 / width, rung / height)
    if (scale < 1) {
      sizes.push({ rung, width: even(width * scale), height: even(height * scale) })
      continue
    }
    const own = { rung, width: even(width), height: even(height) }
    const below = sizes.at(-1)
    if (!below || own.width * own.height >= 1.4 * below.width * below.height) sizes.push(own)
    break
  }
  return [
    ...sizes.map((r) => ({
      codec: 'h264' as const,
      height: r.height,
      width: r.width,
      crf: r.rung >= 720 ? 23 : 24,
      maxrate_kbps: caps[r.rung]!,
    })),
    ...sizes.map((r) => ({
      codec: 'av1' as const,
      height: r.height,
      width: r.width,
      crf: r.rung >= 720 ? 34 : 36,
      maxrate_kbps: Math.round(caps[r.rung]! * 0.6),
    })),
  ]
}

/** Relative encode time of a rendition: posters and audio are quick, then by picture size. */
function cost(r: RenditionProgress): number {
  if (r.kind === 'posters') return 0.08
  if (r.kind === 'audio') return 0.12
  return Math.max(0.12, ((r.width ?? 0) * (r.height ?? 0)) / (1920 * 1080))
}

/** Posters, audio and H.264 up to 720p are done: the title can be published (D-072). */
export function publishedFrom(renditions: RenditionProgress[]): boolean {
  const needed = renditions.filter(
    (r) => r.stage === 'h264' && (r.kind !== 'video' || (r.height ?? 0) <= 720),
  )
  return needed.length > 0 && needed.every((r) => r.status === 'done')
}

/** The renditions a job makes, in order, with progress from the mock clock. */
function renditionsFor(
  j: StoredJob,
  stage: ProcessingJob['stage'],
  progress: number,
): RenditionProgress[] {
  if (stage === 'uploading' || stage === 'probe' || stage === 'failed') return []
  const blank = {
    width: null,
    height: null,
    language: null,
    label: null,
    bytes: null,
    avg_kbps: null,
    peak_kbps: null,
    encode_seconds: null,
    error: null,
  }
  const plan: RenditionProgress[] = [
    {
      ...blank,
      name: 'posters',
      stage: 'h264',
      kind: 'posters',
      codec: 'jpeg',
      status: 'pending',
      progress: 0,
    },
    {
      ...blank,
      name: 'audio_0',
      stage: 'h264',
      kind: 'audio',
      codec: 'aac',
      status: 'pending',
      progress: 0,
      language: 'en',
      label: 'English',
    },
    ...j.ladder.map((r) => ({
      ...blank,
      name: `${r.codec}_${r.height}p`,
      stage: r.codec,
      kind: 'video' as const,
      codec: r.codec,
      status: 'pending' as const,
      progress: 0,
      width: r.width ?? null,
      height: r.height,
      // What capped CRF typically lands at: a little over half the cap.
      avg_kbps: Math.round(r.maxrate_kbps * 0.55),
      peak_kbps: r.maxrate_kbps,
    })),
  ]
  const finished = (r: RenditionProgress): RenditionProgress => {
    const kbps = r.kind === 'audio' ? 128 : r.kind === 'posters' ? 0 : (r.avg_kbps ?? 0)
    const bytes =
      r.kind === 'posters' ? 600_000 : Math.round((kbps * 1000 * j.file.duration_sec) / 8)
    return {
      ...r,
      status: 'done',
      progress: 1,
      bytes,
      avg_kbps: r.kind === 'posters' ? null : kbps,
      encode_seconds: 1,
    }
  }
  const order = ['h264', 'av1'] as const
  return order.flatMap((s) => {
    const rows = plan.filter((r) => r.stage === s)
    const at = order.indexOf(s)
    const now = stage === 'h264' ? 0 : stage === 'av1' ? 1 : stage === 'ready' ? 2 : -1
    if (now > at) return rows.map(finished)
    if (now < at) return rows.map((r) => ({ ...r, avg_kbps: null, peak_kbps: null }))
    // The renditions of a stage run at once, each on its own worker (D-072): the cheap ones
    // finish first, the stage ends with the costliest.
    const longest = Math.max(...rows.map(cost))
    return rows.map((r) => {
      const share = cost(r) / longest
      if (progress >= share) return finished(r)
      return {
        ...r,
        status: 'running' as const,
        progress: progress / share,
        avg_kbps: null,
        peak_kbps: null,
      }
    })
  })
}

function jobView(j: StoredJob, db?: Db): ProcessingJob {
  const base = {
    id: j.id,
    title_id: j.title_id,
    episode: j.episode ?? null,
    file: j.file,
    ladder: j.ladder,
    error: j.error,
    created_at: j.created_at,
    // Auto subtitles of this cut, made beside the job (D-073).
    subtitles: (db?.tracks ?? [])
      .filter((x) => x.origin === 'auto' && x.asset_id === `asset_${j.id}`)
      .map((x) => {
        settle(db!, x)
        return {
          id: x.id,
          language: x.language,
          label: x.label,
          status: x.status,
          progress: x.progress,
          error: x.error,
        }
      }),
  }
  // The job's progress is over the whole job, as the API reports it: AV1 is the bigger share.
  const overall = (stage: ProcessingJob['stage'], p: number) =>
    stage === 'h264' ? 0.4 * p : stage === 'av1' ? 0.4 + 0.6 * p : stage === 'ready' ? 1 : 0
  const view = (stage: ProcessingJob['stage'], stageProgress: number): ProcessingJob => {
    const renditions = renditionsFor(j, stage, stageProgress)
    return {
      ...base,
      stage,
      progress: overall(stage, stageProgress),
      renditions,
      published: publishedFrom(renditions),
    }
  }
  if (j.started_at === null) return view('uploading', 0)
  let elapsed = (clock() - j.started_at) / 1000
  for (const s of STAGES) {
    if (j.failed_stage === s) return view('failed', 0)
    if (elapsed < STAGE_SECONDS[s]) return view(s, elapsed / STAGE_SECONDS[s])
    elapsed -= STAGE_SECONDS[s]
  }
  return view('ready', 1)
}

export function createUpload(body: Record<string, unknown>): UploadSession {
  return run((db, a) => {
    const t = findStudioTitle(db, a, String(body.title_id ?? ''))
    canEdit(a, t)
    const size = Number(body.size)
    const type = String(body.type ?? '')
    if (!VIDEO_TYPES.includes(type)) {
      throw new MockError(422, 'UPLOAD_TYPE', 'Upload an MP4, MOV, MKV or WebM video.')
    }
    if (!Number.isFinite(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
      throw new MockError(422, 'UPLOAD_SIZE', 'Videos can be up to 50 GB.')
    }
    const duration = Number(body.duration_sec)
    const width = Number(body.width)
    const height = Number(body.height)
    if (!(duration > 0) || !(width > 0) || !(height > 0)) {
      throw new MockError(422, 'UPLOAD_PROBE', 'That file did not open as a video.')
    }
    const rights = String(body.rights_basis ?? '')
    if (!RIGHTS_BASES.includes(rights) || body.rights_confirmed !== true) {
      throw new MockError(
        422,
        'UPLOAD_RIGHTS',
        'Confirm that you own this film or hold a licence for it before uploading.',
      )
    }
    // A series' videos are its episodes' cuts; a film has one of its own (D-079).
    const episodeId = typeof body.episode_id === 'string' ? body.episode_id : null
    if (t.kind !== 'series' && episodeId)
      throw new MockError(422, 'UPLOAD_EPISODE', 'This title has no episodes.')
    if (t.kind === 'series' && !episodeId)
      throw new MockError(422, 'UPLOAD_EPISODE', 'Choose the episode this video is for.')
    if (episodeId && !t.seasons.some((se) => se.episodes.some((e) => e.id === episodeId)))
      throw new MockError(422, 'UPLOAD_EPISODE', 'That episode is not part of this title.')
    const name = String(body.filename ?? 'video').slice(0, 200)
    // Resuming: the same file for the same title continues its session.
    const existing = db.uploads.find(
      (u) =>
        u.title_id === t.id &&
        (u.episode_id ?? null) === episodeId &&
        u.status === 'open' &&
        Date.parse(u.expires_at) > clock() &&
        u.file.name === name &&
        u.file.size === size &&
        u.user_id === a.id,
    )
    if (existing) return uploadView(existing)
    if (!a.roles.includes('editor') && !a.roles.includes('admin')) {
      const used = db.uploads
        .filter((u) => u.user_id === a.id && u.status !== 'aborted')
        .reduce((sum, u) => sum + u.file.size, 0)
      if (used + size > UPLOAD_QUOTA_BYTES) {
        throw new MockError(422, 'UPLOAD_QUOTA', 'This video is larger than your storage left.')
      }
    }
    const count = Math.max(1, Math.ceil(size / partSize))
    const u: StoredUpload = {
      id: newId('upl'),
      title_id: t.id,
      episode_id: episodeId,
      part_size: partSize,
      parts: Array.from({ length: count }, (_, i) => ({
        number: i + 1,
        etag: null,
        sha256: null,
      })),
      completed: false,
      status: 'open',
      rights_basis: rights,
      expires_at: iso(clock() + 7 * 86_400_000),
      job_id: null,
      file: { name, size, type, duration_sec: duration, width, height, sha256: '' },
      idempotency_key: null,
      user_id: a.id,
    }
    db.uploads.push(u)
    audit(db, a, 'upload started', `${t.title}: ${name}`)
    return uploadView(u)
  })
}

function uploadView(u: StoredUpload): UploadSession {
  return {
    id: u.id,
    title_id: u.title_id,
    episode_id: u.episode_id ?? null,
    part_size: u.part_size,
    parts: u.parts.map((p) => ({
      number: p.number,
      done: p.etag !== null,
      etag: p.etag,
      sha256: p.sha256,
    })),
    completed: u.completed,
    job_id: u.job_id,
    expires_at: u.expires_at,
  }
}

function openUpload(db: Db, a: { id: string }, id: string): StoredUpload {
  const u = db.uploads.find((x) => x.id === id && x.user_id === a.id)
  if (!u) throw new MockError(404, 'UPLOAD_NOT_FOUND', 'That upload was not found.')
  return u
}

const HEX64 = /^[0-9a-f]{64}$/

/** SHA-256 of the parts' SHA-256s: the whole file's checksum, as storage computes it. */
async function wholeSha256(partHexes: string[]): Promise<string> {
  const joined = new Uint8Array(partHexes.length * 32)
  partHexes.forEach((h, i) => {
    for (let j = 0; j < 32; j++) joined[i * 32 + j] = parseInt(h.slice(j * 2, j * 2 + 2), 16)
  })
  return toHex(await crypto.subtle.digest('SHA-256', joined))
}

/** URLs to PUT parts, each valid only with that part's SHA-256 (as storage signs them). */
export function partUrls(
  id: string,
  body: Record<string, unknown>,
): { parts: { number: number; url: string }[]; expires_at: string } {
  return run((db, a) => {
    const u = openUpload(db, a, id)
    if (u.status !== 'open' || Date.parse(u.expires_at) <= clock()) {
      throw new MockError(409, 'UPLOAD_CLOSED', 'This upload has ended. Start it again.')
    }
    const asked = Array.isArray(body.parts)
      ? (body.parts as { number: unknown; sha256: unknown }[])
      : []
    if (!asked.length || asked.length > 16) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Ask for 1 to 16 parts.')
    }
    const exp = iso(clock() + 3_600_000)
    return {
      parts: asked.map((p) => {
        const n = Number(p.number)
        const sha = String(p.sha256 ?? '')
        if (!Number.isInteger(n) || n < 1 || n > u.parts.length || !HEX64.test(sha)) {
          throw new MockError(422, 'VALIDATION_ERROR', `This upload has ${u.parts.length} parts.`)
        }
        return {
          number: n,
          url: `/mock-storage/uploads/${u.id}/${n}?sha256=${sha}&expires=${encodeURIComponent(exp)}`,
        }
      }),
      expires_at: exp,
    }
  })
}

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** Stands in for the storage bucket: checks the part against the checksum its URL was signed
 * for (403 for another header, 400 for changed bytes), then stores it. */
export async function receivePart(
  uploadId: string,
  part: number,
  bytes: ArrayBuffer,
  signedSha: string,
  headerSha: string | null,
): Promise<{ etag: string }> {
  const db = load()
  const u = db.uploads.find((x) => x.id === uploadId)
  if (!u || u.status !== 'open') throw new MockError(404, 'NoSuchUpload', 'That upload has ended.')
  const p = u.parts.find((x) => x.number === part)
  if (!p) throw new MockError(404, 'NoSuchUpload', 'No such part.')
  if (!headerSha) throw new MockError(400, 'MissingChecksum', 'Send x-amz-checksum-sha256.')
  const declared = toHex(Uint8Array.from(atob(headerSha), (c) => c.charCodeAt(0)).buffer)
  if (declared !== signedSha) {
    throw new MockError(403, 'SignatureDoesNotMatch', 'The checksum is not the one signed.')
  }
  const actual = toHex(await crypto.subtle.digest('SHA-256', bytes))
  if (actual !== signedSha) {
    throw new MockError(400, 'XAmzContentChecksumMismatch', 'The part does not match its checksum.')
  }
  const fresh = load()
  const fp = fresh.uploads.find((x) => x.id === uploadId)!.parts.find((x) => x.number === part)!
  fp.etag = actual.slice(0, 32)
  fp.sha256 = actual
  save(fresh)
  return { etag: fp.etag }
}

export function cancelUpload(id: string): void {
  run((db, a) => {
    const u = openUpload(db, a, id)
    if (u.status !== 'open')
      throw new MockError(409, 'UPLOAD_CLOSED', 'This upload has already ended.')
    u.status = 'aborted'
    u.parts.forEach((p) => {
      p.etag = null
      p.sha256 = null
    })
  })
}

export function getUpload(id: string): UploadSession {
  return run((db, a) => uploadView(openUpload(db, a, id)))
}

export async function completeUpload(
  id: string,
  body: Record<string, unknown>,
  key: string | null,
): Promise<ProcessingJob> {
  if (!key) throw new MockError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key.')
  // What storage would compute from the parts it holds (run() itself is synchronous).
  const held = load()
    .uploads.find((x) => x.id === id)
    ?.parts.map((p) => p.sha256)
  const expected =
    held && held.every((h): h is string => h !== null) ? await wholeSha256(held) : null
  return run((db, a) => {
    const u = openUpload(db, a, id)
    if (u.completed) {
      if (u.idempotency_key === key && u.job_id)
        return jobView(
          db.jobs.find((j) => j.id === u.job_id)!,
          db,
        )
      throw new MockError(409, 'UPLOAD_COMPLETED', 'This upload is already complete.')
    }
    const sent = Array.isArray(body.parts) ? (body.parts as { number: number; etag: string }[]) : []
    for (const p of u.parts) {
      if (!p.etag || sent.find((s) => s.number === p.number)?.etag !== p.etag) {
        throw new MockError(
          422,
          'UPLOAD_INCOMPLETE',
          `Part ${p.number} is missing or does not match.`,
        )
      }
    }
    if (u.status !== 'open' || Date.parse(u.expires_at) <= clock()) {
      throw new MockError(409, 'UPLOAD_CLOSED', 'This upload has ended. Start it again.')
    }
    const sha = typeof body.sha256 === 'string' && HEX64.test(body.sha256) ? body.sha256 : null
    if (!sha) throw new MockError(422, 'VALIDATION_ERROR', 'Send the file’s SHA-256 checksum.')
    if (sha !== expected) {
      throw new MockError(
        422,
        'UPLOAD_CHECKSUM',
        'The file’s checksum does not match what was uploaded.',
      )
    }
    u.completed = true
    u.status = 'completed'
    u.idempotency_key = key
    const job: StoredJob = {
      id: newId('job'),
      title_id: u.title_id,
      file: { ...u.file, sha256: sha },
      ladder: ladderFor(u.file.width, u.file.height),
      error: null,
      created_at: iso(clock()),
      started_at: clock(),
      // A clip shorter than two seconds cannot make the ladder: the probe fails it.
      failed_stage: u.file.duration_sec < 2 ? 'probe' : null,
    }
    if (job.failed_stage) job.error = 'The video is too short to process (under 2 seconds).'
    db.jobs.push(job)
    // Its audio is transcribed beside the encoder (D-073).
    const titled = db.titles.find((x) => x.id === u.title_id)
    if (titled && !job.failed_stage) db.tracks.push(autoTrack(titled, `asset_${job.id}`, job.id))
    u.job_id = job.id
    const t = db.titles.find((x) => x.id === u.title_id)
    if (t && u.episode_id) {
      // An episode's cut (D-079): the episode follows this job; the series keeps none.
      for (const se of t.seasons) {
        const e = se.episodes.find((x) => x.id === u.episode_id)
        if (!e) continue
        e.job_id = job.id
        job.episode = { id: e.id, season: se.number, number: e.number, title: e.title }
      }
      t.updated_at = iso(clock())
    } else if (t) {
      t.job_id = job.id
      t.updated_at = iso(clock())
    }
    audit(db, a, 'upload completed, processing started', t?.title ?? u.title_id)
    return jobView(job, db)
  })
}

export function listJobs(): { items: ProcessingJob[] } {
  return run((db, a) => ({
    items: db.jobs
      .filter((j) => {
        const t = db.titles.find((x) => x.id === j.title_id)
        return t && visible(a, t)
      })
      .map((j) => jobView(j, db))
      .reverse(),
  }))
}

export function retryJob(id: string): ProcessingJob {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const j = db.jobs.find((x) => x.id === id)
    if (!j) throw new MockError(404, 'JOB_NOT_FOUND', 'That job was not found.')
    if (jobView(j).stage !== 'failed')
      throw new MockError(409, 'JOB_NOT_FAILED', 'Only failed jobs can be retried.')
    if (j.file.duration_sec < 2) {
      throw new MockError(
        422,
        'JOB_UNRECOVERABLE',
        'This file is too short; upload a longer video.',
      )
    }
    j.failed_stage = null
    j.error = null
    j.started_at = clock()
    audit(db, a, 'processing retried', j.file.name)
    return jobView(j, db)
  })
}

// ---- Subtitles (D-073) ---------------------------------------------------------------------

/** How long the mock's speech-to-text takes once the H.264 stage starts. */
const TRANSCRIBE_SECONDS = 10
const SAMPLE_DURATION = 50
/** The sample stream's English speech (public/media/sample/subs/en.vtt): the preview's draft. */
const SAMPLE_CUES: SubtitleCue[] = [
  { start: 1, end: 5.5, text: 'Every film hits harder when you are not alone.' },
  { start: 9, end: 14.5, text: 'Previously: the lights went down and the room went quiet.' },
  { start: 17, end: 22, text: 'This is a sample stream, made from Afterglow’s own artwork.' },
  { start: 23, end: 28.5, text: 'It plays in place of every title until real films are uploaded.' },
  {
    start: 30,
    end: 35,
    text: 'Try the quality menu: it lists the data each setting uses per hour.',
  },
  { start: 37, end: 42, text: 'Seek along the bar to see a preview of each moment.' },
  { start: 43.5, end: 48.5, text: 'When the credits roll, the next episode is one tap away.' },
]
const ENGINE = 'faster-whisper small (preview)'
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  yo: 'Yorùbá',
  ha: 'Hausa',
  ig: 'Igbo',
  pcm: 'Nigerian Pidgin',
  fr: 'French',
  pt: 'Portuguese',
  es: 'Spanish',
  de: 'German',
  ar: 'Arabic',
  sw: 'Swahili',
  hi: 'Hindi',
  ko: 'Korean',
  ja: 'Japanese',
  zh: 'Chinese',
}
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/
const languageName = (tag: string) => LANGUAGE_NAMES[tag.split('-')[0]!] ?? tag

/** The cut a title's subtitles are timed to: its newest job's file, or the sample stream. */
function cutOf(
  db: Db,
  t: StudioTitle,
): { asset_id: string; duration: number; job: StoredJob | null } | null {
  const job = [...db.jobs]
    .reverse()
    .find((j) => j.title_id === t.id && jobView(j).stage !== 'failed')
  if (job && ['h264', 'av1', 'ready'].includes(jobView(job).stage))
    return { asset_id: `asset_${job.id}`, duration: job.file.duration_sec, job }
  if (t.created_by === 'seed')
    return { asset_id: 'asset_sample', duration: SAMPLE_DURATION, job: null }
  return null
}

function autoTrack(t: StudioTitle, assetId: string, jobId: string | null): StoredTrack {
  return {
    id: newId('sub'),
    title_id: t.id,
    asset_id: assetId,
    job_id: jobId,
    origin: 'auto',
    audio_order: 0,
    language: 'en',
    label: 'English (auto)',
    status: 'queued',
    progress: 0,
    cue_count: 0,
    version: 1,
    engine: null,
    language_probability: null,
    error: null,
    reviewed_by: null,
    reviewed_at: null,
    updated_at: iso(clock()),
    cues: [],
  }
}

/** Auto drafts are off for Yorùbá and Hausa (D-076): the sample cut's second audio track is
 * Yorùbá, so its auto track is skipped with the way forward, as ingest leaves it. */
function skippedTrack(t: StudioTitle, assetId: string): StoredTrack {
  return {
    ...autoTrack(t, assetId, null),
    audio_order: 1,
    language: 'yo',
    label: 'Yorùbá (auto)',
    status: 'skipped',
    error:
      'Auto subtitles are off for Yorùbá: speech-to-text is not accurate enough in it yet. ' +
      'Upload subtitles for this language.',
  }
}

/** Moves an auto track on with the clock: queued until its job's H.264 stage, then
 * transcribing, then a draft of what was said. */
function settle(db: Db, tr: StoredTrack) {
  if (tr.origin !== 'auto' || (tr.status !== 'queued' && tr.status !== 'running')) return
  const job = tr.job_id ? db.jobs.find((j) => j.id === tr.job_id) : null
  let elapsed = TRANSCRIBE_SECONDS
  if (job) {
    if (job.started_at === null || job.failed_stage) return
    elapsed = (clock() - job.started_at) / 1000 - STAGE_SECONDS.probe - STAGE_SECONDS.waiting
  }
  if (elapsed < 0) return
  if (elapsed < TRANSCRIBE_SECONDS) {
    tr.status = 'running'
    tr.progress = elapsed / TRANSCRIBE_SECONDS
    return
  }
  const duration = job ? job.file.duration_sec : SAMPLE_DURATION
  tr.cues = SAMPLE_CUES.filter((c) => c.start < duration).map((c) => ({
    ...c,
    end: Math.min(c.end, duration),
  }))
  tr.cue_count = tr.cues.length
  tr.status = 'draft'
  tr.progress = 1
  tr.version += 1
  tr.engine = ENGINE
  tr.language_probability = 0.97
  tr.error = tr.cues.length ? null : 'No speech was found in this audio track.'
  tr.updated_at = iso(clock())
}

function tracksOf(
  db: Db,
  t: StudioTitle,
): { cut: ReturnType<typeof cutOf>; tracks: StoredTrack[] } {
  const cut = cutOf(db, t)
  if (!cut) return { cut, tracks: [] }
  // The sample stream's English draft, as ingest would have made it.
  if (
    !cut.job &&
    !db.tracks.some(
      (x) => x.asset_id === cut.asset_id && x.title_id === t.id && x.origin === 'auto',
    )
  ) {
    db.tracks.push(autoTrack(t, cut.asset_id, null), skippedTrack(t, cut.asset_id))
  }
  const tracks = db.tracks.filter((x) => x.title_id === t.id && x.asset_id === cut.asset_id)
  tracks.forEach((x) => settle(db, x))
  tracks.sort(
    (a, b) =>
      a.origin.localeCompare(b.origin) ||
      (a.audio_order ?? 99) - (b.audio_order ?? 99) ||
      a.language.localeCompare(b.language),
  )
  return { cut, tracks }
}

function trackView(tr: StoredTrack): StudioSubtitleTrack {
  return {
    id: tr.id,
    origin: tr.origin,
    audio_order: tr.audio_order,
    language: tr.language,
    label: tr.label,
    status: tr.status,
    progress: tr.progress,
    cue_count: tr.cue_count,
    version: tr.version,
    engine: tr.engine,
    language_probability: tr.language_probability,
    error: tr.error,
    reviewed_by: tr.reviewed_by,
    reviewed_at: tr.reviewed_at,
    updated_at: tr.updated_at,
  }
}
const trackDetail = (tr: StoredTrack): StudioSubtitleDetail => ({
  ...trackView(tr),
  cues: tr.cues.map((c) => ({ ...c })),
})

function findTrack(db: Db, a: Actor, titleId: string, trackId: string) {
  const t = findStudioTitle(db, a, titleId)
  const tr = db.tracks.find((x) => x.id === trackId && x.title_id === t.id)
  if (!tr) throw new MockError(404, 'SUBTITLES_NOT_FOUND', 'Those subtitles were not found.')
  settle(db, tr)
  const cut = cutOf(db, t)
  return { t, tr, duration: cut?.duration ?? SAMPLE_DURATION }
}

function writer(db: Db, a: Actor, titleId: string, trackId: string) {
  need(a, 'editor', 'creator')
  const found = findTrack(db, a, titleId, trackId)
  canEdit(a, found.t)
  return found
}

const changed = () =>
  new MockError(
    409,
    'SUBTITLES_CHANGED',
    'Someone saved these subtitles after you opened them. Reload to see their changes.',
  )

/** For tests: makes an auto track's run fail, as a sandbox error would. */
export function failMockSubtitles(trackId: string, message = 'the sandbox ran out of memory') {
  const db = load()
  const tr = db.tracks.find((x) => x.id === trackId)
  if (tr) {
    tr.status = 'failed'
    tr.error = `Transcribing failed: ${message}`
    tr.job_id = null
  }
  save(db)
}

export function listSubtitles(titleId: string): StudioSubtitles {
  return run((db, a) => {
    need(a, 'editor', 'moderator', 'creator')
    const t = findStudioTitle(db, a, titleId)
    const { cut, tracks } = tracksOf(db, t)
    return {
      asset_id: cut?.asset_id ?? null,
      duration_sec: cut?.duration ?? null,
      items: tracks.map(trackView),
    }
  })
}

export function getSubtitleTrack(titleId: string, trackId: string): StudioSubtitleDetail {
  return run((db, a) => {
    need(a, 'editor', 'moderator', 'creator')
    return trackDetail(findTrack(db, a, titleId, trackId).tr)
  })
}

export function saveSubtitleTrack(
  titleId: string,
  trackId: string,
  body: Record<string, unknown>,
): StudioSubtitleDetail {
  return run((db, a) => {
    const { t, tr, duration } = writer(db, a, titleId, trackId)
    if (tr.status === 'queued' || tr.status === 'running')
      throw new MockError(
        409,
        'SUBTITLES_BUSY',
        'These subtitles are still being transcribed. Try again shortly.',
      )
    if (body.version !== tr.version) throw changed()
    const cues = cueRules.checked(body.cues, duration)
    if (!cues.length && tr.status === 'ready')
      throw new MockError(
        422,
        'VALIDATION_ERROR',
        'Live subtitles need at least one cue: delete them instead.',
      )
    tr.cues = cues
    tr.cue_count = cues.length
    tr.version += 1
    tr.updated_at = iso(clock())
    if (tr.status === 'failed' || tr.status === 'skipped') {
      tr.status = 'draft'
      tr.error = null
    }
    if (tr.status === 'ready') {
      tr.reviewed_by = a.name
      tr.reviewed_at = iso(clock())
    }
    audit(db, a, `subtitles edited (${tr.label})`, t.title)
    return trackDetail(tr)
  })
}

export function approveSubtitleTrack(
  titleId: string,
  trackId: string,
  body: Record<string, unknown>,
): StudioSubtitleDetail {
  return run((db, a) => {
    const { t, tr } = writer(db, a, titleId, trackId)
    if (tr.status !== 'draft')
      throw new MockError(409, 'SUBTITLES_NOT_DRAFT', 'Only a draft can be approved.')
    if (body.version !== tr.version) throw changed()
    if (!tr.cue_count)
      throw new MockError(422, 'VALIDATION_ERROR', 'These subtitles have no cues to approve.')
    tr.status = 'ready'
    tr.reviewed_by = a.name
    tr.reviewed_at = iso(clock())
    tr.updated_at = iso(clock())
    audit(db, a, `subtitles approved (${tr.label})`, t.title)
    return trackDetail(tr)
  })
}

export function withdrawSubtitleTrack(titleId: string, trackId: string): StudioSubtitleDetail {
  return run((db, a) => {
    const { t, tr } = writer(db, a, titleId, trackId)
    if (tr.origin !== 'auto' || tr.status !== 'ready')
      throw new MockError(
        409,
        'SUBTITLES_NOT_READY',
        'Only reviewed auto subtitles can be withdrawn.',
      )
    tr.status = 'draft'
    tr.version += 1
    tr.updated_at = iso(clock())
    audit(db, a, `subtitles withdrawn (${tr.label})`, t.title)
    return trackDetail(tr)
  })
}

export function retrySubtitleTrack(titleId: string, trackId: string): StudioSubtitleDetail {
  return run((db, a) => {
    const { t, tr } = writer(db, a, titleId, trackId)
    if (tr.origin !== 'auto' || tr.status !== 'failed')
      throw new MockError(409, 'SUBTITLES_NOT_FAILED', 'Only failed auto subtitles can be retried.')
    // The mock's run starts over now.
    const job = cutOf(db, t)?.job ?? null
    tr.job_id = job && job.started_at !== null ? job.id : null
    tr.status = 'queued'
    tr.progress = 0
    tr.error = null
    tr.updated_at = iso(clock())
    audit(db, a, `subtitles retried (${tr.label})`, t.title)
    return trackDetail(tr)
  })
}

function base64Bytes(data: unknown): Uint8Array {
  if (
    typeof data !== 'string' ||
    !data ||
    data.length > 2_800_000 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    throw new MockError(422, 'VALIDATION_ERROR', 'The file did not arrive whole: try again.')
  try {
    const bin = atob(data)
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  } catch {
    throw new MockError(422, 'VALIDATION_ERROR', 'The file did not arrive whole: try again.')
  }
}

export function uploadSubtitleTrack(
  titleId: string,
  body: Record<string, unknown>,
): StudioSubtitleDetail {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const t = findStudioTitle(db, a, titleId)
    canEdit(a, t)
    const language = typeof body.language === 'string' ? body.language : ''
    if (!LANGUAGE_TAG.test(language))
      throw new MockError(422, 'VALIDATION_ERROR', 'Give the language as a code, such as en or yo.')
    const label =
      typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 64) : null
    const cut = cutOf(db, t)
    if (!cut)
      throw new MockError(
        409,
        'SUBTITLES_NO_VIDEO',
        'Upload the film first: subtitles are timed to its video.',
      )
    const cues = cueRules.parse(
      cueRules.decode(base64Bytes(body.data)),
      String(body.format),
      cut.duration,
    )
    let tr = db.tracks.find(
      (x) =>
        x.title_id === t.id &&
        x.asset_id === cut.asset_id &&
        x.origin === 'upload' &&
        x.language === language,
    )
    if (!tr) {
      tr = {
        ...autoTrack(t, cut.asset_id, null),
        origin: 'upload',
        audio_order: null,
        language,
        version: 0,
      }
      db.tracks.push(tr)
    }
    tr.label = label ?? languageName(language)
    tr.cues = cues
    tr.cue_count = cues.length
    tr.version += 1
    tr.status = 'ready'
    tr.progress = 1
    tr.engine = null
    tr.error = null
    tr.reviewed_by = a.name
    tr.reviewed_at = iso(clock())
    tr.updated_at = iso(clock())
    audit(db, a, `subtitles uploaded (${tr.label})`, t.title)
    return trackDetail(tr)
  })
}

export function deleteSubtitleTrack(titleId: string, trackId: string): void {
  run((db, a) => {
    const { t, tr } = writer(db, a, titleId, trackId)
    if (tr.origin !== 'upload')
      throw new MockError(
        409,
        'SUBTITLES_AUTO',
        'Auto subtitles stay with the film: withdraw them to keep them off.',
      )
    db.tracks = db.tracks.filter((x) => x.id !== tr.id)
    audit(db, a, `subtitles deleted (${tr.label})`, t.title)
  })
}

// ---- Collections --------------------------------------------------------------------------------

export function listCollections(): { items: StudioCollection[] } {
  return run((db, a) => {
    need(a, 'editor')
    return { items: db.collections }
  })
}

export function saveCollection(id: string, body: Record<string, unknown>): StudioCollection {
  return run((db, a) => {
    need(a, 'editor')
    const c = db.collections.find((x) => x.id === id)
    if (!c) throw new MockError(404, 'COLLECTION_NOT_FOUND', 'That collection was not found.')
    const ids = Array.isArray(body.title_ids) ? (body.title_ids as string[]) : c.title_ids
    if (ids.some((x) => !db.titles.some((t) => t.id === x && t.status === 'published'))) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Collections can hold only published titles.')
    }
    if (c.kind === 'hero' && (ids.length < 1 || ids.length > 5)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'The hero shows 1 to 5 titles.')
    }
    const starts = body.starts_at === undefined ? c.starts_at : (body.starts_at as string | null)
    const ends = body.ends_at === undefined ? c.ends_at : (body.ends_at as string | null)
    if (starts && ends && !(Date.parse(ends) > Date.parse(starts))) {
      throw new MockError(422, 'VALIDATION_ERROR', 'The schedule must end after it starts.')
    }
    c.title_ids = [...new Set(ids)]
    if (typeof body.title === 'string' && body.title.trim())
      c.title = body.title.trim().slice(0, 80)
    c.starts_at = starts
    c.ends_at = ends
    audit(db, a, 'collection edited', c.title)
    return c
  })
}

export function moveCollection(id: string, dir: unknown): { items: StudioCollection[] } {
  return run((db, a) => {
    need(a, 'editor')
    const i = db.collections.findIndex((x) => x.id === id)
    const j = i + (dir === 'up' ? -1 : 1)
    // The hero stays first; rows move among themselves.
    if (i < 0 || db.collections[i]!.kind === 'hero' || j < 1 || j >= db.collections.length) {
      return { items: db.collections }
    }
    const [c] = db.collections.splice(i, 1)
    db.collections.splice(j, 0, c!)
    audit(db, a, `row moved ${dir === 'up' ? 'up' : 'down'}`, c!.title)
    return { items: db.collections }
  })
}

// ---- Users, moderation, audit, health -----------------------------------------------------------

export function listStudioUsers(): { items: StudioUser[] } {
  return run((db, a) => {
    need(a)
    return { items: listAccountUsers().map((u) => ({ ...u, roles: db.roles[u.id] ?? [] })) }
  })
}

export function setUserRoles(userId: string, body: Record<string, unknown>): StudioUser {
  return run((db, a) => {
    need(a)
    const user = listAccountUsers().find((u) => u.id === userId)
    if (!user) throw new MockError(404, 'USER_NOT_FOUND', 'That user was not found.')
    const roles = Array.isArray(body.roles) ? (body.roles as StudioRole[]) : null
    const valid: StudioRole[] = ['admin', 'editor', 'moderator', 'creator']
    if (!roles || roles.some((r) => !valid.includes(r)))
      throw new MockError(422, 'VALIDATION_ERROR', 'Unknown role.')
    if (userId === a.id && !roles.includes('admin')) {
      throw new MockError(409, 'LAST_ADMIN', 'You can’t remove your own admin role here.')
    }
    db.roles[userId] = [...new Set(roles)]
    audit(db, a, `roles set: ${roles.join(', ') || 'none'}`, user.email)
    return { ...user, roles: db.roles[userId]! }
  })
}

export function moderationQueue(): { items: ModerationReport[] } {
  return run((_db, a) => {
    need(a, 'moderator')
    return { items: reportsQueue().map(({ by: _by, ...r }) => (void _by, r)) }
  })
}

export function moderate(id: string, action: unknown): ModerationReport {
  return run((db, a) => {
    need(a, 'moderator')
    if (action !== 'remove' && action !== 'dismiss')
      throw new MockError(422, 'VALIDATION_ERROR', 'Remove or dismiss.')
    const { by: _by, ...r } = resolveReport(id, action)
    void _by
    audit(
      db,
      a,
      `report ${action === 'remove' ? 'upheld, content removed' : 'dismissed'}`,
      `${r.target.kind} ${r.target.id}`,
    )
    return r
  })
}

export function auditLog(): { items: AuditEntry[] } {
  return run((db, a) => {
    need(a)
    return { items: db.audit.slice(0, 200) }
  })
}

registerAccountData({
  exportFor: (userId) => ({ studio_roles: load().roles[userId] ?? [] }),
  remove: (userId) => {
    const db = load()
    delete db.roles[userId]
    db.uploads = db.uploads.filter((u) => u.user_id !== userId)
    save(db)
  },
})

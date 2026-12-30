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
  AcceptanceIn,
  ApplicationQueue,
  AuditEntry,
  EpisodeStill,
  JobStage,
  LicenceAcceptance,
  MyApplication,
  ProducerAgreement,
  ProducerApplication,
  QueuedApplication,
  StillFrames,
  StillUpload,
  TitleAgreement,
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
import { addNotification } from './social.ts'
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

/** An accepted online licence (D-102): never edited; a new one supersedes it. */
interface StoredAcceptance extends LicenceAcceptance {
  title_id: string
  user_id: string
  superseded_at: string | null
}

/** A "Submit your film" application (D-101). */
interface StoredApplication extends ProducerApplication {
  user_id: string
  account_email: string
  account_name: string
}

interface Db {
  titles: StudioTitle[]
  acceptances: StoredAcceptance[]
  applications: StoredApplication[]
  /** Revenue terms editors set per producer title (D-105); none: the default share. */
  revenue_terms: Record<string, { share_pct: number; effective_from: string | null }>
  /** Still uploads received by the mock bucket: key → size, type and checksum. */
  stills: Record<string, { size: number; content_type: string; sha256: string }>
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
  acceptances: [],
  applications: [],
  revenue_terms: {},
  stills: {},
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
      agreement: 'none',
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
  for (const t of db.titles) {
    t.publish_blockers = blockers(db, t, at)
    t.agreement = agreementStatus(db, t.id)
  }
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

/** Whether an account holds a staff role (P4: staff can't be restricted from Studio). */
export function isStaffAccount(userId: string): boolean {
  return (load().roles[userId] ?? []).some((r) => r !== 'creator')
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
/**
 * Producer trust (P4): whether the Studio viewer is staff, and whether they own a title (staff
 * count as owning every title). Throws if they have no Studio role at all.
 */
export function studioAccess(titleId?: string): { staff: boolean; owns: boolean; id: string } {
  return run((db, a) => {
    const staff = isStaffActor(a)
    const t = titleId ? db.titles.find((x) => x.id === titleId) : undefined
    return { staff, owns: staff || (!!t && t.submitted_by === a.id), id: a.id }
  })
}
const NO_MARKERS = { intro: null, recap: null, credits_start: null }
const NO_STILL: EpisodeStill = { status: 'none', source: null, src: null, srcset: null, error: '' }

/** Episodes as the API reports them (D-079): each one's cut from its latest job (ready once
 * one has published, kept while a replacement processes), and a scheduled episode whose time
 * has passed shown as out (the scheduler's work). */
function refresh(db: Db, t: StudioTitle): StudioTitle {
  const now = clock()
  for (const se of t.seasons) {
    for (const e of se.episodes) {
      e.synopsis ??= ''
      e.still ??= { ...NO_STILL }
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
      agreement: 'none',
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
        synopsis: typeof e.synopsis === 'string' ? e.synopsis.trim() : (kept?.synopsis ?? ''),
        still: kept?.still ?? { ...NO_STILL },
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
      const signed = agreementStatus(db, t.id)
      if (t.submitted_by && signed !== 'current')
        throw new MockError(
          422,
          'AGREEMENT_REQUIRED',
          signed === 'none'
            ? 'Accept the licence for this title first (Licence tab).'
            : db.acceptances.find((x) => x.title_id === t.id && x.superseded_at === null)
                  ?.agreement_version !== AGREEMENT.version
              ? 'The licence text has changed: accept the new version first (Licence tab).'
              : 'The revenue terms have changed: accept the licence again (Licence tab).',
        )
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

// ---- Producer onboarding (P1, D-101 to D-104) -------------------------------------------------
// The same rules as backend/app/modules/onboarding: one application at a time from a verified
// account; editors approve (the account becomes a creator) or decline with a reason; a
// producer's own title goes to review only with the current licence accepted. The mock does
// not decode pictures: an episode still shows generated art in place of the chosen frame or
// the uploaded file (the real API converts it in the media sandbox).

const PLACEHOLDER_NOTICE =
  "PLACEHOLDER TEXT: to be replaced by the lawyer's version. This wording is a draft for " +
  'testing the process and is not legal advice.'
const BRAND = process.env.NEXT_PUBLIC_BRAND_NAME || 'Afterglow'
const AGREEMENT: ProducerAgreement = {
  version: 'placeholder-2026-12b',
  placeholder: true,
  notice: PLACEHOLDER_NOTICE,
  heading: 'Non-exclusive streaming licence',
  body: `1. Grant. The Licensor grants ${BRAND} a non-exclusive licence to stream the Work, and the
   artwork, stills, synopsis, trailer and credits supplied with it, to viewers in the
   Territory during the Term, on ${BRAND}'s websites and apps.

2. Non-exclusive. The Licensor keeps every other right in the Work and may license it to
   anyone else, on any terms, at any time.

3. Optional rights. ${BRAND} may also offer the rights the Licensor ticks in the Schedule
   (offline downloads, short clips, playback without an account, subtitle translation), and
   no others.

4. What the Licensor confirms. The Licensor owns the Work or holds every right needed to grant
   this licence; the music in the Work is cleared for streaming in the Territory as declared
   in the Schedule; every identifiable performer agreed in writing to appear and to the
   Work's distribution, with a parent's or guardian's written consent for anyone under 18;
   and the Work does not infringe anyone's rights. The Licensor will show the releases and
   music licences to ${BRAND} on request.

5. Takedown. ${BRAND} may stop showing the Work at any time, for any reason. The Licensor may
   ask ${BRAND} to stop showing it, and ${BRAND} will do so within 30 days.

6. Payment. ${BRAND} pays the Licensor the Revenue share in the Schedule: that percentage
   of the net revenue ${BRAND} attributes to the Work under its published revenue rules, from
   the Effective date in the Schedule, for as long as this licence lasts.

7. Term. The licence starts when the Licensor accepts it and lasts for the Term in the
   Schedule, unless ended under clause 5.

8. Acceptance. Typing a full name and accepting below is the Licensor's signature. The person
   accepting confirms they are the Licensor or are authorised to act for the Licensor.
`,
}

export function producerAgreement(): ProducerAgreement {
  return AGREEMENT
}

/** Reads and writes the Studio store without a Studio role (applicants have none yet). */
function open<T>(fn: (db: Db) => T): T {
  const db = load()
  seed(db)
  const out = fn(db)
  save(db)
  return out
}

function signedIn() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to submit a film.')
  return v
}

/** The revenue share producers are offered unless an editor sets another (D-105). */
const DEFAULT_SHARE_PCT = 60

/** The day the share starts for an acceptance on `day`: the offered day, or `day` if later. */
const effectiveOn = (offered: string | null, day: string) =>
  offered && offered > day ? offered : day

function agreementStatus(db: Db, titleId: string): StudioTitle['agreement'] {
  const a = db.acceptances.find((x) => x.title_id === titleId && x.superseded_at === null)
  if (!a) return 'none'
  if (a.agreement_version !== AGREEMENT.version) return 'outdated'
  // With an editor's terms, the acceptance must have agreed to them (no terms: the share stands).
  const terms = db.revenue_terms[titleId]
  if (
    terms &&
    (a.revenue_share_pct !== terms.share_pct ||
      a.revenue_effective_from !== effectiveOn(terms.effective_from, a.accepted_at.slice(0, 10)))
  )
    return 'outdated'
  return 'current'
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const bad = (message: string) => new MockError(422, 'VALIDATION_ERROR', message)
const HTTPS = /^https:\/\/[^\s/]+\.[^\s]+$/i
const APPLICANT_ROLES = ['producer', 'director', 'distributor', 'rights_holder']

const applicationView = (a: StoredApplication): ProducerApplication => {
  const out: Partial<StoredApplication> = { ...a }
  delete out.user_id
  delete out.account_email
  delete out.account_name
  return out as ProducerApplication
}

export function myApplication(): MyApplication {
  const v = signedIn()
  return open((db) => {
    const mine = db.applications.filter((a) => a.user_id === v.user.id)
    const latest = mine.at(-1) ?? null
    const creator = (db.roles[v.user.id] ?? []).includes('creator')
    return {
      application: latest ? applicationView(latest) : null,
      is_creator: creator,
      can_apply: !creator && !mine.some((a) => a.status === 'pending'),
    }
  })
}

export function applyProducer(body: Record<string, unknown>): ProducerApplication {
  const v = signedIn()
  return open((db) => {
    if ((db.roles[v.user.id] ?? []).includes('creator'))
      throw new MockError(409, 'ALREADY_CREATOR', 'You can already submit films: open the Studio.')
    if (db.applications.some((a) => a.user_id === v.user.id && a.status === 'pending'))
      throw new MockError(
        409,
        'APPLICATION_PENDING',
        'Your application is being read: we’ll reply soon.',
      )
    const recent = db.applications.filter(
      (a) => a.user_id === v.user.id && Date.parse(a.created_at) > clock() - 30 * DAY_MS,
    )
    if (recent.length >= 5)
      throw new MockError(429, 'RATE_LIMITED', 'Too many applications this month. Try later.')
    if (body.confirmed !== true) throw bad('Confirm that what you wrote is true.')
    if (!v.user.email_verified)
      throw new MockError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Verify your email first, so we can reply to you.',
      )
    const legal = text(body.legal_name, 120)
    const film = text(body.film_title, 120)
    const synopsis = text(body.synopsis, 1000)
    if (legal.length < 2) throw bad('Write your full legal name.')
    if (film.length < 2) throw bad('Write the film’s title.')
    if (synopsis.length < 20) throw bad('Write a synopsis of at least 20 characters.')
    if (!APPLICANT_ROLES.includes(String(body.applicant_role))) throw bad('Choose your role.')
    if (!/^[A-Z]{2}$/.test(String(body.country))) throw bad('Choose your country.')
    for (const k of ['website', 'screener_url'] as const) {
      const link = text(body[k], 300)
      if (link && !HTTPS.test(link)) throw bad('Links must start with https://.')
    }
    const phone = text(body.phone, 32)
    if (phone && !/^\+?[0-9 ()-]{6,32}$/.test(phone))
      throw bad('Enter a phone number with its country code, like +234 803 000 0000.')
    const year = Number(body.film_year)
    if (!Number.isInteger(year) || year < 1900 || year > 2100) throw bad('Give the film’s year.')
    const a: StoredApplication = {
      id: newId('app'),
      status: 'pending',
      legal_name: legal,
      company: text(body.company, 120),
      applicant_role: body.applicant_role as StoredApplication['applicant_role'],
      country: String(body.country),
      phone,
      website: text(body.website, 300),
      film_title: film,
      film_kind: body.film_kind === 'series' ? 'series' : 'movie',
      film_year: year,
      film_language: text(body.film_language, 8) || 'en',
      synopsis,
      screener_url: text(body.screener_url, 300),
      rights_statement: body.rights_statement === 'licensed' ? 'licensed' : 'own_all',
      note: text(body.note, 1000),
      created_at: iso(clock()),
      decided_at: null,
      decline_reason: '',
      user_id: v.user.id,
      account_email: v.user.email,
      account_name: v.user.display_name,
    }
    db.applications.push(a)
    return applicationView(a)
  })
}

export function withdrawApplication(id: string): void {
  const v = signedIn()
  open((db) => {
    const a = db.applications.find((x) => x.id === id && x.user_id === v.user.id)
    if (!a) throw new MockError(404, 'APPLICATION_NOT_FOUND', 'That application was not found.')
    if (a.status !== 'pending')
      throw new MockError(
        409,
        'STATUS_CONFLICT',
        'Only an application being read can be withdrawn.',
      )
    a.status = 'withdrawn'
    a.decided_at = iso(clock())
  })
}

export function applicationQueue(status: string | null): ApplicationQueue {
  return run((db, a) => {
    need(a, 'editor')
    const want = status || 'pending'
    const items: QueuedApplication[] = db.applications
      .filter((x) => x.status === want)
      .sort((x, y) => (want === 'pending' ? 1 : -1) * x.created_at.localeCompare(y.created_at))
      .map((x) => ({
        ...applicationView(x),
        account_email: x.account_email,
        account_name: x.account_name,
        earlier: db.applications.filter(
          (y) => y.user_id === x.user_id && y.created_at < x.created_at,
        ).length,
      }))
    return { items, pending: db.applications.filter((x) => x.status === 'pending').length }
  })
}

function decide(id: string, approve: boolean, reason: string): ProducerApplication {
  return run((db, a) => {
    need(a, 'editor')
    const app = db.applications.find((x) => x.id === id)
    if (!app) throw new MockError(404, 'APPLICATION_NOT_FOUND', 'That application was not found.')
    if (app.status !== 'pending')
      throw new MockError(409, 'STATUS_CONFLICT', `This application is already ${app.status}.`)
    if (!approve && reason.length < 2) throw bad('Say why, in a few words.')
    app.status = approve ? 'approved' : 'declined'
    app.decided_at = iso(clock())
    app.decline_reason = approve ? '' : reason
    if (approve)
      db.roles[app.user_id] = [
        ...new Set<StudioRole>([...(db.roles[app.user_id] ?? []), 'creator']),
      ]
    audit(db, a, approve ? 'producer approved' : 'producer declined', app.account_email)
    addNotification(app.user_id, {
      kind: approve ? 'producer_approved' : 'producer_declined',
      key: `producer:${app.id}`,
      title: approve ? 'Welcome to the Studio' : 'About your application',
      body: approve
        ? `Your application for ${app.film_title} is approved. Add your film now.`
        : reason,
      href: approve ? '/studio/titles' : '/submit',
    })
    return applicationView(app)
  })
}

export const approveApplication = (id: string) => decide(id, true, '')
export const declineApplication = (id: string, body: Record<string, unknown>) =>
  decide(id, false, text(body.reason, 300))

function acceptanceView(x: StoredAcceptance): LicenceAcceptance {
  const out: Partial<StoredAcceptance> = { ...x }
  delete out.title_id
  delete out.user_id
  delete out.superseded_at
  return out as LicenceAcceptance
}

export function titleAgreement(id: string): TitleAgreement {
  return run((db, a) => {
    const t = findStudioTitle(db, a, id)
    const current = db.acceptances.find((x) => x.title_id === t.id && x.superseded_at === null)
    const terms = db.revenue_terms[t.id]
    const editor = a.roles.includes('admin') || a.roles.includes('editor')
    return {
      status: agreementStatus(db, t.id),
      required: t.submitted_by !== null,
      agreement: AGREEMENT,
      acceptance: current ? acceptanceView(current) : null,
      terms: {
        share_pct: terms?.share_pct ?? DEFAULT_SHARE_PCT,
        effective_from: terms?.effective_from ?? null,
        default: !terms,
        can_edit:
          editor && t.submitted_by !== null && (t.status === 'draft' || t.status === 'in_review'),
      },
    }
  })
}

export function setRevenueTerms(id: string, body: Record<string, unknown>): TitleAgreement {
  const share = Number(body.share_pct)
  if (!Number.isFinite(share) || share < 0 || share > 100)
    throw bad('Enter a share from 0 to 100 %.')
  if (Math.abs(share * 100 - Math.round(share * 100)) > 1e-6)
    throw bad('Use at most two decimal places for the share.')
  const from = body.effective_from
  if (
    from !== null &&
    from !== undefined &&
    (typeof from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(from))
  )
    throw bad('Enter the effective date as a date.')
  run((db, a) => {
    need(a, 'editor')
    const t = findStudioTitle(db, a, id)
    if (t.submitted_by === null)
      throw new MockError(
        409,
        'STATUS_CONFLICT',
        'Revenue terms are for titles a producer submitted.',
      )
    if (t.status !== 'draft' && t.status !== 'in_review')
      throw new MockError(
        409,
        'STATUS_CONFLICT',
        'The terms can change only while the title is not out.',
      )
    db.revenue_terms[t.id] = {
      share_pct: Math.round(share * 100) / 100,
      effective_from: typeof from === 'string' ? from : null,
    }
    audit(db, a, 'licence terms set', t.title)
  })
  return titleAgreement(id)
}

const yes = (b: boolean) => (b ? 'yes' : 'no')

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function acceptAgreement(
  id: string,
  body: Partial<AcceptanceIn>,
): Promise<TitleAgreement> {
  const b = body
  if (b.agreement_version !== AGREEMENT.version)
    throw new MockError(409, 'AGREEMENT_CHANGED', 'The licence text changed. Read the new version.')
  const offered = titleAgreement(id).terms
  if (
    b.revenue_share_pct !== offered.share_pct ||
    (b.effective_from ?? null) !== offered.effective_from
  )
    throw new MockError(
      409,
      'AGREEMENT_CHANGED',
      'The revenue terms have changed since you opened the licence. Read them again.',
    )
  if (b.territory_mode === 'countries' && !b.territories?.length)
    throw bad('Choose at least one country, or worldwide.')
  if ((b.music_basis === 'licensed' || b.music_basis === 'mixed') && !b.music_tracks?.length)
    throw bad('List each licensed track: its title and who holds its rights.')
  if (!b.music_confirmed) throw bad('Confirm the music is cleared for streaming.')
  if (!b.cast_consent) throw bad('Every identifiable performer must have agreed in writing.')
  if (b.minors && !b.guardian_consent)
    throw bad('Performers under 18 need a parent’s or guardian’s written consent.')
  if (!b.authorised) throw bad('Confirm you are the licensor or authorised to act for them.')
  const term = Number(b.term_years)
  if (!Number.isInteger(term) || term < 1 || term > 10) throw bad('Choose a term of 1 to 10 years.')
  const licensor = text(b.licensor, 160)
  const signer = text(b.signer_name, 120)
  const capacity = text(b.signer_capacity, 120)
  if (licensor.length < 2 || signer.length < 2 || capacity.length < 2)
    throw bad('Write the licensor, your full name and your role.')
  // Checked before the text is hashed, then written in one go (as the API does).
  const prepared = run((db, a) => {
    const t = findStudioTitle(db, a, id)
    if (t.submitted_by !== a.id)
      throw new MockError(
        403,
        'STUDIO_FORBIDDEN',
        'Only the producer who submitted this title can accept.',
      )
    if (t.status !== 'draft' && t.status !== 'in_review')
      throw new MockError(
        409,
        'STATUS_CONFLICT',
        'The licence can change only while the title is not out.',
      )
    return { title: t.title, user: a.id }
  })
  const at = new Date(clock())
  const effective = effectiveOn(offered.effective_from, at.toISOString().slice(0, 10))
  const territories = b.territory_mode === 'countries' ? [...new Set(b.territories)].sort() : []
  const tracks = b.music_tracks ?? []
  const music = {
    original: 'all original to the Work',
    none: 'no music',
    licensed: `licensed: ${tracks.map((x) => `${x.title} (${x.rights_holder})`).join('; ')}`,
    mixed: `original and licensed: ${tracks.map((x) => `${x.title} (${x.rights_holder})`).join('; ')}`,
  }[b.music_basis ?? 'original']
  const full =
    [
      PLACEHOLDER_NOTICE,
      '',
      `${AGREEMENT.heading} (${AGREEMENT.version})`,
      '',
      AGREEMENT.body.trimEnd(),
      '',
      'Schedule',
      `- Work: ${prepared.title}`,
      `- Licensor: ${licensor}`,
      `- Accepted by: ${signer}, ${capacity}`,
      `- Territory: ${territories.length ? territories.join(', ') : 'worldwide'}`,
      `- Term: ${term} year${term !== 1 ? 's' : ''}`,
      `- Offline downloads: ${yes(!!b.downloads)}`,
      `- Short clips: ${yes(!!b.clips)}`,
      `- Playback without an account: ${yes(!!b.guest_playback)}`,
      `- Subtitle translation: ${yes(!!b.translation)}`,
      `- Music: ${music}`,
      `- Cast: every identifiable performer agreed in writing${b.minors ? '; performers under 18 with a guardian’s written consent' : ''}`,
      `- Revenue share: ${offered.share_pct}% of the net revenue attributed to the Work`,
      `- Effective date: ${effective}`,
      `- Accepted at: ${at.toISOString().slice(0, 19)}+00:00`,
    ].join('\n') + '\n'
  const digest = await sha256Hex(full)
  run((db, a) => {
    const t = findStudioTitle(db, a, id)
    for (const x of db.acceptances)
      if (x.title_id === t.id && x.superseded_at === null) x.superseded_at = iso(at.getTime())
    const ends = new Date(at)
    ends.setUTCFullYear(ends.getUTCFullYear() + term)
    db.acceptances.push({
      id: newId('acc'),
      title_id: t.id,
      user_id: prepared.user,
      superseded_at: null,
      agreement_version: AGREEMENT.version,
      placeholder: true,
      text: full,
      text_sha256: digest,
      licensor,
      signer_name: signer,
      signer_capacity: capacity,
      territory_mode: territories.length ? 'countries' : 'worldwide',
      territories,
      term_years: term,
      downloads: !!b.downloads,
      clips: !!b.clips,
      guest_playback: !!b.guest_playback,
      translation: !!b.translation,
      music_basis: b.music_basis ?? 'original',
      music_tracks: tracks,
      cast_consent: true,
      minors: !!b.minors,
      guardian_consent: !!b.guardian_consent,
      revenue_share_pct: offered.share_pct,
      revenue_effective_from: effective,
      accepted_at: at.toISOString(),
      ends_at: ends.toISOString(),
    })
    // The licence record follows the acceptance (D-102).
    t.rights = {
      ...t.rights,
      licence_type: 'direct_non_exclusive',
      licence_source: `Online licence ${AGREEMENT.version}, accepted by ${signer}`,
      licence_proof_url: '',
      owner: licensor,
      starts_at: at.toISOString(),
      ends_at: ends.toISOString(),
      territory_mode: territories.length ? 'allow' : 'deny',
      territories,
      downloads: !!b.downloads,
      clips: !!b.clips,
      guest_playback: !!b.guest_playback,
    }
    t.updated_at = iso(at.getTime())
    audit(db, a, 'licence accepted', t.title)
    t.agreement = 'current'
  })
  return titleAgreement(id)
}

// ---- Episode stills (D-104) ---------------------------------------------------------------

/** Generated 16:9 art standing in for a picture: the mock decodes no images. */
function stillArt(seed: string): string {
  const rng = rngFor(seed)
  const hue = Math.floor(rng() * 50) // reds, oranges and golds only: no purple
  const sky = `hsl(${hue} 55% ${20 + Math.floor(rng() * 15)}%)`
  const sun = `hsl(${30 + Math.floor(rng() * 15)} 70% 70%)`
  const hill = `hsl(${hue} 30% 10%)`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="${sky}"/><circle cx="${40 + Math.floor(rng() * 80)}" cy="48" r="14" fill="${sun}"/><path d="M0 70 Q40 ${50 + Math.floor(rng() * 10)} 80 66 T160 62 V90 H0Z" fill="${hill}"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function findEpisode(t: StudioTitle, eid: string) {
  const e = t.seasons.flatMap((s) => s.episodes).find((x) => x.id === eid)
  if (!e) throw new MockError(404, 'EPISODE_NOT_FOUND', 'That episode was not found.')
  return e
}

export function stillFrames(id: string, eid: string): StillFrames {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const t = findStudioTitle(db, a, id)
    const e = findEpisode(t, eid)
    if (e.video !== 'ready') return { items: [], expires_at: 0 }
    return {
      items: [1, 2, 3].map((index) => ({ index, url: stillArt(`${eid}:frame:${index}`) })),
      expires_at: Math.floor(clock() / 1000) + 600,
    }
  })
}

const STILL_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const STILL_MAX = 10 * 1024 * 1024

export function startStillUpload(
  id: string,
  eid: string,
  body: Record<string, unknown>,
): StillUpload {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const t = findStudioTitle(db, a, id)
    canEdit(a, t)
    findEpisode(t, eid)
    const size = Number(body.size)
    const type = String(body.content_type)
    const sha = String(body.sha256 ?? '')
    if (!STILL_TYPES.includes(type)) throw bad('Use a JPEG, PNG or WebP picture.')
    if (!(size > 0) || size > STILL_MAX)
      throw new MockError(422, 'STILL_TOO_LARGE', 'Use a picture of 10 MB or less.')
    if (!/^[A-Za-z0-9+/]{43}=$/.test(sha)) throw bad('The file’s checksum is not valid.')
    const key = `stills/${eid}/${crypto.randomUUID().replace(/-/g, '')}`
    return {
      key,
      url: `/mock-storage/${key}?type=${encodeURIComponent(type)}&size=${size}&sha256=${encodeURIComponent(sha)}`,
      headers: { 'Content-Type': type, 'x-amz-checksum-sha256': sha },
    }
  })
}

/** Stands in for the bucket: refuses bytes that are not the size and checksum signed for. */
export async function receiveStill(
  key: string,
  data: ArrayBuffer,
  signed: { type: string; size: number; sha256: string },
  header: string | null,
): Promise<void> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  const b64 = btoa(String.fromCharCode(...new Uint8Array(digest)))
  if (data.byteLength !== signed.size || b64 !== signed.sha256 || header !== signed.sha256)
    throw new MockError(400, 'BAD_DIGEST', 'The file does not match its checksum.')
  open((db) => {
    db.stills[key] = { size: signed.size, content_type: signed.type, sha256: signed.sha256 }
  })
}

export function setStill(id: string, eid: string, body: Record<string, unknown>): EpisodeStill {
  return run((db, a) => {
    need(a, 'editor', 'creator')
    const t = findStudioTitle(db, a, id)
    canEdit(a, t)
    const e = findEpisode(t, eid)
    let seed: string
    if (body.source === 'frame') {
      const n = Number(body.frame)
      if (e.video !== 'ready' || !(n >= 1 && n <= 3))
        throw new MockError(
          422,
          'STILL_NO_FRAME',
          'This episode has no frames yet: upload its video, or a picture instead.',
        )
      seed = `${eid}:frame:${n}`
    } else if (body.source === 'upload') {
      const key = String(body.key ?? '')
      if (!key.startsWith(`stills/${eid}/`)) throw bad('Upload the picture first.')
      if (!db.stills[key])
        throw new MockError(422, 'STILL_NOT_UPLOADED', 'The picture did not arrive. Try again.')
      delete db.stills[key]
      seed = key
    } else throw bad('Choose a frame or upload a picture.')
    // The real API answers "processing" and a worker converts it; the mock is done at once.
    const src = stillArt(seed)
    e.still = { status: 'ready', source: body.source, src, srcset: `${src} 640w`, error: '' }
    t.updated_at = iso(clock())
    audit(db, a, 'episode still set', `${t.title} · ${e.title}`)
    return e.still
  })
}

export function removeStill(id: string, eid: string): void {
  run((db, a) => {
    need(a, 'editor', 'creator')
    const t = findStudioTitle(db, a, id)
    canEdit(a, t)
    const e = findEpisode(t, eid)
    e.still = { ...NO_STILL }
    audit(db, a, 'episode still removed', `${t.title} · ${e.title}`)
  })
}

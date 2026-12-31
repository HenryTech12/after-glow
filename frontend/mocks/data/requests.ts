// Film requests for the preview (D-092), with the API's rules: accounts only, one request per
// film per account, the same film however it is typed, a film already here is pointed to, and
// the Studio sees demand without who asked. The preview's catalogue is watchable everywhere, so
// a group the Studio links arrives at once, with a notice for each requester.
import type { DemandDashboard, DemandGroup, DemandTitle, FilmRequest } from '@/lib/api/types'

import { allowedFor, registerAccountData, viewer } from './accounts'
import { allTitles, findSummary, fold, HOME_COUNTRY, matchScore } from './catalogue'
import { MockError } from './errors'
import { addNotification } from './social'

const STORAGE_KEY = 'afterglow-mock-requests'
const DAY = 24 * 60 * 60 * 1000
const DAILY_LIMIT = 20
const LINK = /(https?:\/\/|www\.)\S+/i

interface RequestRecord extends Omit<FilmRequest, 'title'> {
  user_id: string
  demand_key: string
  territory: string
  title_id: string | null
}

interface Stored {
  requests: RequestRecord[]
  seeded: boolean
}

const empty = (): Stored => ({ requests: [], seeded: false })
let memory: Stored | null = null

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
function load(): Stored {
  const s = storage()
  if (!s) return (memory ??= empty())
  try {
    const raw = s.getItem(STORAGE_KEY)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Stored>) } : empty()
  } catch {
    return empty()
  }
}
function save(db: Stored) {
  const s = storage()
  if (!s) {
    memory = db
    return
  }
  s.setItem(STORAGE_KEY, JSON.stringify(db))
}

/** Test helper: forget every request. */
export function resetRequests() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

let clock: () => number = () => Date.now()
export function setRequestsClock(fn: (() => number) | null) {
  clock = fn ?? (() => Date.now())
}
const iso = (ms: number) => new Date(ms).toISOString()
const newId = () => crypto.randomUUID()

/** The same film however it is typed: case, accents, punctuation and a leading article. */
export function demandKey(text: string): string {
  const words = fold(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .join(' ')
  const bare = words.replace(/^(the|a|an) /, '')
  return (bare || words).slice(0, 120)
}

// Preview demand from made-up viewers, so the Studio dashboard has something to show.
const SAMPLE: [string, string, number, number, string][] = [
  // [name as typed, country, how many, days ago, note]
  ['Lagos Rain', 'NG', 14, 2, 'Saw the trailer at a festival.'],
  ['The Market Queen', 'NG', 9, 5, ''],
  ['market queen', 'GH', 4, 12, 'My mum keeps asking for it.'],
  ['Accra by Night', 'GH', 6, 1, ''],
  ['Ọmọ Ìyá', 'NG', 5, 20, 'Yoruba subtitles please.'],
  ['Harbour Lights', 'GB', 3, 40, ''],
  ['Nairobi Half Life 2', 'KE', 2, 70, ''],
]

function seed(db: Stored) {
  if (db.seeded) return
  db.seeded = true
  const t = clock()
  for (const [name, country, n, ago, note] of SAMPLE) {
    for (let i = 0; i < n; i++) {
      db.requests.push({
        id: newId(),
        user_id: `mock-viewer-${demandKey(name)}-${i}`,
        kind: 'text',
        title_text: name,
        demand_key: demandKey(name),
        year: null,
        note: i === 0 ? note : '',
        territory: country,
        title_id: null,
        status: 'open',
        decline_reason: '',
        created_at: iso(t - (ago + i * 0.5) * DAY),
        arrived_at: null,
      })
    }
  }
}

function change<T>(fn: (db: Stored) => T): T {
  const db = load()
  seed(db)
  const out = fn(db)
  save(db)
  return out
}

function me() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to request a film.')
  return v
}

function view(r: RequestRecord): FilmRequest {
  const t = r.status === 'arrived' && r.title_id ? findSummary(r.title_id) : null
  return {
    id: r.id,
    kind: r.kind,
    title_text: r.title_text,
    year: r.year,
    note: r.note,
    status: r.status,
    decline_reason: r.status === 'declined' ? r.decline_reason : '',
    title: t ? { id: t.id, slug: t.slug, title: t.title } : null,
    created_at: r.created_at,
    arrived_at: r.arrived_at,
  }
}

const words = (s: unknown) =>
  typeof s === 'string' ? s.split(/\s+/).filter(Boolean).join(' ') : ''

/** Returns the request and whether it is new (201) or one already made (200). */
export function createRequest(body: Record<string, unknown>): {
  request: FilmRequest
  created: boolean
} {
  const v = me()
  const text = words(body.title_text)
  const titleId = typeof body.title_id === 'string' ? body.title_id : ''
  const note = words(body.note).slice(0, 280)
  const year =
    typeof body.year === 'number' && body.year >= 1888 && body.year <= 2100 ? body.year : null
  if (!!text === !!titleId || (body.title_text !== undefined && text.length < 2)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Give the film’s name or a title, not both.')
  }
  if (text.length > 120) throw new MockError(422, 'VALIDATION_ERROR', 'Keep the name shorter.')
  if (LINK.test(text) || LINK.test(note)) {
    throw new MockError(422, 'REQUEST_FILTERED', 'Leave links out of requests.')
  }
  return change((db) => {
    let key: string
    let state: Pick<RequestRecord, 'status' | 'title_id' | 'decline_reason'> = {
      status: 'open',
      title_id: null,
      decline_reason: '',
    }
    if (titleId) {
      const t = findSummary(titleId)
      if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'We could not find that title.')
      if (!allowedFor(v.profile, t.age_rating)) {
        throw new MockError(403, 'REQUEST_NOT_ALLOWED', 'This title isn’t for this profile.')
      }
      // Every preview title is watchable everywhere.
      throw new MockError(409, 'REQUEST_ALREADY_AVAILABLE', `${t.title} is already here.`, {
        slug: t.slug,
        title: t.title,
      })
    } else {
      key = demandKey(text)
      const here = allTitles().find(
        (t) => t.title.toLowerCase() === text.toLowerCase() && allowedFor(v.profile, t.age_rating),
      )
      if (here) {
        throw new MockError(409, 'REQUEST_ALREADY_AVAILABLE', `${here.title} is already here.`, {
          slug: here.slug,
          title: here.title,
        })
      }
      const group = db.requests
        .filter((r) => r.demand_key === key && r.status !== 'open')
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
      if (group) {
        state = {
          status: group.status === 'arrived' ? 'linked' : group.status,
          title_id: group.title_id,
          decline_reason: group.decline_reason,
        }
      }
    }
    const existing = db.requests.find((r) => r.user_id === v.user.id && r.demand_key === key)
    if (existing) return { request: view(existing), created: false }
    const today = db.requests.filter(
      (r) => r.user_id === v.user.id && Date.parse(r.created_at) > clock() - DAY,
    )
    if (today.length >= DAILY_LIMIT) {
      throw new MockError(429, 'RATE_LIMITED', 'That’s a lot of requests today. Try tomorrow.')
    }
    const row: RequestRecord = {
      id: newId(),
      user_id: v.user.id,
      kind: 'text',
      title_text: text,
      demand_key: key,
      year,
      note,
      territory: HOME_COUNTRY,
      ...state,
      created_at: iso(clock()),
      arrived_at: null,
    }
    db.requests.push(row)
    arrive(db)
    return { request: view(row), created: true }
  })
}

export function myRequests(titleId?: string | null): { items: FilmRequest[] } {
  const v = me()
  return change((db) => ({
    items: db.requests
      .filter((r) => r.user_id === v.user.id && (!titleId || r.demand_key === `title:${titleId}`))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 100)
      .map(view),
  }))
}

export function withdrawRequest(id: string): void {
  const v = me()
  change((db) => {
    const i = db.requests.findIndex((r) => r.id === id && r.user_id === v.user.id)
    if (i < 0) {
      throw new MockError(
        404,
        'REQUEST_NOT_FOUND',
        'That request is not yours or no longer exists.',
      )
    }
    db.requests.splice(i, 1)
  })
}

/** Linked requests arrive: every preview title is watchable, so at once. */
function arrive(db: Stored) {
  for (const r of db.requests) {
    if (r.status !== 'linked' || !r.title_id) continue
    const t = findSummary(r.title_id)
    if (!t) continue
    r.status = 'arrived'
    r.arrived_at = iso(clock())
    if (!r.user_id.startsWith('mock-viewer-')) {
      addNotification(r.user_id, {
        kind: 'request_arrived',
        key: `request:${r.id}`,
        title: `${t.title} is here`,
        body: 'The film you asked for is now on Afterglow. Enjoy the show.',
        href: `/title/${t.slug}`,
      })
    }
  }
}

// ---- Studio ------------------------------------------------------------------------------------

function demandTitle(id: string | null): DemandTitle | null {
  const t = id ? findSummary(id) : null
  return t ? { id: t.id, slug: t.slug, title: t.title, status: 'published' } : null
}

export function demand(q: {
  days: string
  status?: string | null
  q?: string | null
}): DemandDashboard {
  if (!['7', '28', '90', 'all'].includes(q.days)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose 7, 28 or 90 days, or all.')
  }
  const days = q.days === 'all' ? null : Number(q.days)
  const since = days ? clock() - days * DAY : null
  const term = (q.q ?? '').trim().toLowerCase()
  return change((db) => {
    const byKey = new Map<string, RequestRecord[]>()
    for (const r of db.requests) byKey.set(r.demand_key, [...(byKey.get(r.demand_key) ?? []), r])
    const groups: DemandGroup[] = []
    for (const [key, rows] of byKey) {
      if (term && !rows.some((r) => r.title_text.toLowerCase().includes(term))) continue
      rows.sort((a, b) => b.created_at.localeCompare(a.created_at))
      const linked = rows.some((r) => r.status === 'linked' || r.status === 'arrived')
      const declined = rows.some((r) => r.status === 'declined')
      const status = linked ? 'linked' : declined ? 'declined' : 'open'
      const countries = new Map<string, number>()
      for (const r of rows) countries.set(r.territory, (countries.get(r.territory) ?? 0) + 1)
      const label = rows[0]!.title_text
      groups.push({
        key,
        label,
        kind: rows[0]!.kind,
        status,
        decline_reason:
          status === 'declined' ? (rows.find((r) => r.decline_reason)?.decline_reason ?? '') : '',
        requests: rows.length,
        in_period: since
          ? rows.filter((r) => Date.parse(r.created_at) >= since).length
          : rows.length,
        arrived: rows.filter((r) => r.status === 'arrived').length,
        first_at: rows.at(-1)!.created_at,
        last_at: rows[0]!.created_at,
        years: [...new Set(rows.map((r) => r.year).filter((y): y is number => y !== null))].sort(),
        countries: [...countries]
          .map(([country, requests]) => ({ country, requests }))
          .sort((a, b) => b.requests - a.requests || a.country.localeCompare(b.country))
          .slice(0, 5),
        notes: rows
          .filter((r) => r.note)
          .slice(0, 3)
          .map((r) => r.note),
        title: linked ? demandTitle(rows.find((r) => r.title_id)?.title_id ?? null) : null,
        suggestions:
          status === 'open' && rows[0]!.kind === 'text'
            ? allTitles()
                .map((t) => ({ t, score: matchScore(label, t.title) }))
                .filter((x) => x.score >= 0.35)
                .sort((a, b) => b.score - a.score)
                .slice(0, 3)
                .map(({ t }) => ({ id: t.id, slug: t.slug, title: t.title, status: 'published' }))
            : [],
      })
    }
    const totals = {
      requests: groups.reduce((n, g) => n + g.requests, 0),
      in_period: groups.reduce((n, g) => n + g.in_period, 0),
      groups: groups.length,
      open: groups.filter((g) => g.status === 'open').length,
      linked: groups.filter((g) => g.status === 'linked').length,
      declined: groups.filter((g) => g.status === 'declined').length,
      arrived: groups.reduce((n, g) => n + g.arrived, 0),
    }
    const shown = groups
      .filter((g) => (!q.status || g.status === q.status) && (!since || g.in_period > 0))
      .sort(
        (a, b) =>
          b.in_period - a.in_period || b.requests - a.requests || a.label.localeCompare(b.label),
      )
      .slice(0, 50)
    return { days, totals, groups: shown }
  })
}

function group(db: Stored, key: unknown): RequestRecord[] {
  const rows = db.requests.filter((r) => r.demand_key === key)
  if (!rows.length)
    throw new MockError(404, 'REQUEST_GROUP_NOT_FOUND', 'No requests for that film.')
  return rows
}

export function linkDemand(body: Record<string, unknown>): { requests: number } {
  return change((db) => {
    const rows = group(db, body.key)
    if (String(body.key).startsWith('title:')) {
      throw new MockError(
        422,
        'VALIDATION_ERROR',
        'Requests for a catalogue title are linked to it already.',
      )
    }
    const t = typeof body.title_id === 'string' ? findSummary(body.title_id) : null
    if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'We could not find that title.')
    const open = rows.filter((r) => r.status !== 'arrived')
    for (const r of open) Object.assign(r, { status: 'linked', title_id: t.id, decline_reason: '' })
    arrive(db)
    return { requests: open.length }
  })
}

export function declineDemand(body: Record<string, unknown>): { requests: number } {
  const reason = words(body.reason).slice(0, 200)
  if (reason.length < 2) throw new MockError(422, 'VALIDATION_ERROR', 'Say why, in a few words.')
  return change((db) => {
    const open = group(db, body.key).filter((r) => r.status !== 'arrived')
    for (const r of open) {
      r.status = 'declined'
      r.decline_reason = reason
      if (r.kind === 'text') r.title_id = null
    }
    return { requests: open.length }
  })
}

export function reopenDemand(body: Record<string, unknown>): { requests: number } {
  return change((db) => {
    const open = group(db, body.key).filter((r) => r.status !== 'arrived')
    for (const r of open) {
      r.status = r.kind === 'title' ? 'linked' : 'open'
      r.decline_reason = ''
      if (r.kind === 'text') r.title_id = null
    }
    return { requests: open.length }
  })
}

// "Export my data" (D-134): the films this person asked for.
registerAccountData({
  exportFor: (userId) => ({
    records: { film_requests: load().requests.filter((r) => r.user_id === userId) },
  }),
  remove: (userId) => {
    const db = load()
    db.requests = db.requests.filter((r) => r.user_id !== userId)
    save(db)
  },
})

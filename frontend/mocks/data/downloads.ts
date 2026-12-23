// Mock download licences (spec 8.13). The rules the API keeps in Increment 15:
// - accounts only (guests cannot download), a profile must be chosen and allowed by age;
// - only titles whose licence allows downloads;
// - at most 25 active downloads per account;
// - a licence expires after 30 days and can be renewed while the rights still allow it.
// The real licence also carries an AES-128 key bound to the account and device; the placeholder
// sample stream is not encrypted (D-046).
import type {
  DownloadLicence,
  DownloadOption,
  EpisodeRef,
  TitleDetail,
} from '../../lib/api/types.ts'
import { toCardTitle } from '../../lib/api/types.ts'
import { allowedFor, registerAccountData, viewer } from './accounts.ts'
import { findTitle } from './catalogue.ts'
import { MockError } from './errors.ts'
import { playbackSession } from './playback.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'

const STORAGE_KEY = 'afterglow:mock-downloads:v1'
export const LICENCE_DAYS = 30
export const MAX_ACTIVE = 25
const DAY = 86_400_000
const LABELS: Record<number, string> = {
  240: 'Data Saver',
  360: 'Standard',
  480: 'Good',
  720: 'High',
}

interface Stored {
  id: string
  user_id: string
  title_id: string
  episode_id: string | null
  height: number
  created_at: string
  expires_at: string
}

let memory: Stored[] | null = null
function load(): Stored[] {
  try {
    if (typeof localStorage === 'undefined') return (memory ??= [])
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as Stored[]
  } catch {
    return []
  }
}
function save(list: Stored[]) {
  try {
    if (typeof localStorage === 'undefined') memory = list
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    memory = list
  }
}
export function resetDownloads() {
  memory = null
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // No storage.
  }
}

function account() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to download.')
  if (!v.profile) throw new MockError(409, 'PROFILE_REQUIRED', 'Choose who is watching first.')
  return v
}

function downloadable(key: string, profile: Parameters<typeof allowedFor>[0]): TitleDetail {
  const t = findTitle(key)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  if (!t.downloads_allowed) {
    throw new MockError(403, 'DOWNLOADS_NOT_ALLOWED', 'This title can’t be downloaded.')
  }
  if (!allowedFor(profile, t.age_rating)) {
    throw new MockError(403, 'AGE_RESTRICTED', 'This title is not available on this profile.')
  }
  return t
}

/** Quality choices with the size of the whole title at each (spec 8.13). */
export function downloadOptions(titleKey: string): { items: DownloadOption[] } {
  const v = account()
  const t = downloadable(titleKey, v.profile)
  const seconds = t.runtime_min * 60
  return {
    items: SAMPLE_MEDIA.renditions.h264.map((r) => ({
      height: r.height,
      label: `${LABELS[r.height] ?? 'Quality'} · ${r.height}p`,
      size_bytes: Math.round((r.average_bps / 8) * seconds),
    })),
  }
}

function view(s: Stored, now: number): DownloadLicence {
  const t = findTitle(s.title_id)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  const session = playbackSession(t, s.episode_id, now, viewer())
  const r = SAMPLE_MEDIA.renditions.h264.find((x) => x.height === s.height)!
  const sign = (u: string) =>
    `${u}?expires=${encodeURIComponent(new Date(now + DAY).toISOString())}`
  const width = Math.round((s.height * 16) / 9 / 2) * 2
  return {
    id: s.id,
    title: {
      ...toCardTitle(t),
      kind: t.kind,
      runtime_min: t.runtime_min,
      age_rating: t.age_rating,
    },
    episode: session.episode as EpisodeRef | null,
    next_episode: session.next_episode,
    height: s.height,
    size_estimate_bytes: Math.round((r.average_bps / 8) * t.runtime_min * 60),
    created_at: s.created_at,
    expires_at: s.expires_at,
    playlists: {
      video: sign(`/media/sample/h264/${s.height}p/index.m3u8`),
      audio: sign('/media/sample/h264/audio/index.m3u8'),
      video_codecs: s.height >= 480 ? 'avc1.42c01f,mp4a.40.2' : 'avc1.42c01e,mp4a.40.2',
      resolution: `${s.height === 240 ? 426 : width}x${s.height}`,
      bandwidth: r.peak_bps,
    },
    session,
  }
}

export function createDownload(body: Record<string, unknown>, now = Date.now()): DownloadLicence {
  const v = account()
  const t = downloadable(String(body.title_id ?? ''), v.profile)
  const height = Number(body.height)
  if (!SAMPLE_MEDIA.renditions.h264.some((r) => r.height === height)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose one of the qualities offered.')
  }
  const episode = typeof body.episode_id === 'string' ? body.episode_id : null
  const list = load()
  const mine = list.filter((d) => d.user_id === v.user.id && Date.parse(d.expires_at) > now)
  const existing = mine.find((d) => d.title_id === t.id && d.episode_id === episode)
  if (existing) {
    existing.height = height
    save(list)
    return view(existing, now)
  }
  if (mine.length >= MAX_ACTIVE) {
    throw new MockError(
      409,
      'DOWNLOAD_LIMIT',
      `You can keep up to ${MAX_ACTIVE} downloads. Delete one first.`,
    )
  }
  const s: Stored = {
    id: `dl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    user_id: v.user.id,
    title_id: t.id,
    episode_id: episode,
    height,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + LICENCE_DAYS * DAY).toISOString(),
  }
  // Checks the episode exists (and the other playback rules) before the licence is saved.
  view(s, now)
  save([...list, s])
  return view(s, now)
}

export function listDownloads(now = Date.now()): { items: DownloadLicence[] } {
  const v = account()
  return {
    items: load()
      .filter((d) => d.user_id === v.user.id)
      .map((d) => view(d, now)),
  }
}

export function renewDownload(id: string, now = Date.now()): DownloadLicence {
  const v = account()
  const list = load()
  const s = list.find((d) => d.id === id && d.user_id === v.user.id)
  if (!s) throw new MockError(404, 'DOWNLOAD_NOT_FOUND', 'That download was not found.')
  downloadable(s.title_id, v.profile)
  s.expires_at = new Date(now + LICENCE_DAYS * DAY).toISOString()
  save(list)
  return view(s, now)
}

export function deleteDownload(id: string): void {
  const v = account()
  const list = load()
  if (!list.some((d) => d.id === id && d.user_id === v.user.id)) {
    throw new MockError(404, 'DOWNLOAD_NOT_FOUND', 'That download was not found.')
  }
  save(list.filter((d) => d.id !== id))
}

registerAccountData({
  exportFor: (userId) => ({
    downloads: load()
      .filter((d) => d.user_id === userId)
      .map((d) => ({
        title_id: d.title_id,
        episode_id: d.episode_id,
        height: d.height,
        expires_at: d.expires_at,
      })),
  }),
  remove: (userId) => save(load().filter((d) => d.user_id !== userId)),
})

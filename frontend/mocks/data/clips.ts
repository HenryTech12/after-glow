// Mock clips (spec 8.12). The rules the API keeps in Increment 14:
// - accounts only; the title's licence must allow clips;
// - at most 60 seconds, at least 3, and nothing after 85% of the runtime (no endings);
// - the server cuts the excerpt from the HLS segments, so the clip's stream holds only that range.
// The mock plays the sample stream between the clip's start and end instead of cutting a file.
import { type Clip, toCardTitle } from '../../lib/api/types.ts'
import { clipProblem } from '../../lib/clips.ts'
import { registerAccountData, viewer } from './accounts.ts'
import { findTitle } from './catalogue.ts'
import { MockError } from './errors.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'

const STORAGE_KEY = 'afterglow:mock-clips:v1'
const SOURCE_TTL_MS = 30 * 60_000

interface StoredClip {
  id: string
  title_id: string
  episode_id: string | null
  start_sec: number
  end_sec: number
  caption: string
  by: string
  user_id: string
  created_at: string
}

let memory: StoredClip[] | null = null
function load(): StoredClip[] {
  try {
    if (typeof localStorage === 'undefined') return (memory ??= [])
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as StoredClip[]
  } catch {
    return []
  }
}
function save(list: StoredClip[]) {
  try {
    if (typeof localStorage === 'undefined') {
      memory = list
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    memory = list
  }
}
export function resetClips() {
  memory = null
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // No storage: nothing to clear.
  }
}

function view(c: StoredClip, now = Date.now()): Clip {
  const t = findTitle(c.title_id)
  if (!t) throw new MockError(404, 'CLIP_NOT_FOUND', 'That clip was not found.')
  const expires = encodeURIComponent(new Date(now + SOURCE_TTL_MS).toISOString())
  const range = `clip=${c.start_sec}-${c.end_sec}`
  const me = viewer()?.user.id
  return {
    id: c.id,
    title: toCardTitle(t),
    episode_id: c.episode_id,
    start_sec: c.start_sec,
    end_sec: c.end_sec,
    caption: c.caption,
    by: c.by,
    mine: me === c.user_id,
    created_at: c.created_at,
    share_path: `/clips/${c.id}`,
    sources: [
      {
        codec: 'h264',
        url: `/media/sample/h264/master.m3u8?${range}&expires=${expires}`,
        codecs: 'avc1.42c01f,mp4a.40.2',
      },
    ],
  }
}

export function createClip(body: Record<string, unknown>): Clip {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to make clips.')
  if (!v.profile) throw new MockError(409, 'PROFILE_REQUIRED', 'Choose who is watching first.')
  const t = findTitle(String(body.title_id ?? ''))
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  if (!t.clips_allowed) {
    throw new MockError(403, 'CLIPS_NOT_ALLOWED', 'Clips are not allowed for this title.')
  }
  const start = Math.round(Number(body.start_sec) * 10) / 10
  const end = Math.round(Number(body.end_sec) * 10) / 10
  const problem = clipProblem(start, end, SAMPLE_MEDIA.duration_sec)
  if (problem) {
    const code = problem.includes('60')
      ? 'CLIP_TOO_LONG'
      : problem.includes('3 seconds')
        ? 'CLIP_TOO_SHORT'
        : problem.includes('endings')
          ? 'CLIP_TOO_LATE'
          : 'VALIDATION_ERROR'
    throw new MockError(422, code, problem)
  }
  const caption = typeof body.caption === 'string' ? body.caption.trim().slice(0, 120) : ''
  const clip: StoredClip = {
    id: `clp_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    title_id: t.id,
    episode_id: typeof body.episode_id === 'string' ? body.episode_id : null,
    start_sec: start,
    end_sec: end,
    caption,
    by: v.profile.name,
    user_id: v.user.id,
    created_at: new Date().toISOString(),
  }
  save([...load(), clip])
  return view(clip)
}

/** A clip's page is public: shared links open for anyone, with a deep link to the title. */
export function getClip(id: string): Clip {
  const c = load().find((x) => x.id === id)
  if (!c) throw new MockError(404, 'CLIP_NOT_FOUND', 'That clip was not found.')
  return view(c)
}

export function myClips(): Clip[] {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to see your clips.')
  return load()
    .filter((c) => c.user_id === v.user.id)
    .reverse()
    .map((c) => view(c))
}

export function deleteClip(id: string): void {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in first.')
  const list = load()
  if (!list.some((c) => c.id === id && c.user_id === v.user.id)) {
    throw new MockError(404, 'CLIP_NOT_FOUND', 'That clip was not found.')
  }
  save(list.filter((c) => c.id !== id))
}

registerAccountData({
  exportFor: (userId) => ({
    clips: load()
      .filter((c) => c.user_id === userId)
      .map((c) => ({
        title_id: c.title_id,
        start_sec: c.start_sec,
        end_sec: c.end_sec,
        caption: c.caption,
        at: c.created_at,
      })),
  }),
  remove: (userId) => save(load().filter((c) => c.user_id !== userId)),
})

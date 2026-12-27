import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { api, ApiError, send } from '@/lib/api/client'
import { startUpload, studioApi } from '@/lib/api/studio'
import { uploadFile } from '@/lib/api/upload'
import { resetAccounts } from '@/mocks/data/accounts'
import { findTitle, releaseSlot } from '@/mocks/data/catalogue'
import { playbackSession } from '@/mocks/data/playback'
import { resetStudio, setStudioClock, setStudioPartSize } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

// Episodes (D-079): each has its own cut and release; drafts are hidden, a scheduled episode
// is listed with its date and refused until then. The mock keeps these rules as the API does.

const PART = 32 * 1024
let now = Date.now()

async function asRole(role: 'admin' | 'creator') {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({
    email: `${role}@example.com`,
    password: 'films4ever',
    display_name: 'Ada',
  })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
  await studioApi.previewRole(role)
}

async function caught(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p
  } catch (e) {
    if (e instanceof ApiError) return e
    throw e
  }
  throw new Error('expected a refusal')
}

function film() {
  const bytes = new Uint8Array(PART)
  for (let i = 0; i < PART; i++) bytes[i] = (i * 7) % 251
  return new File([bytes], 'ep.mp4', { type: 'video/mp4' })
}

const upload = (titleId: string, episodeId?: string) =>
  startUpload({
    title_id: titleId,
    episode_id: episodeId,
    filename: 'ep.mp4',
    size: PART,
    type: 'video/mp4',
    duration_sec: 120,
    width: 1280,
    height: 720,
    rights_basis: 'owner',
    rights_confirmed: true,
  })

beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetStudio()
  setStudioPartSize(PART)
  now = Date.now()
  setStudioClock(() => now)
})
afterEach(() => {
  setStudioClock(null)
  setStudioPartSize(null)
})

describe('the catalogue mock', () => {
  it('lists the last episodes of kano-to-cairo as coming on Fridays at 19:00 UTC', () => {
    const t = findTitle('kano-to-cairo')!
    const eps = t.seasons[0]!.episodes
    expect(eps.slice(0, 4).every((e) => !e.releases_at)).toBe(true)
    const [a, b] = eps.slice(4).map((e) => Date.parse(e.releases_at!))
    expect(new Date(a!).getUTCDay()).toBe(5)
    expect(new Date(a!).getUTCHours()).toBe(19)
    expect(b! - a!).toBe(7 * 86_400_000)
    expect(a!).toBeGreaterThan(Date.now())
  })

  it('works out the next Friday from any day, never the past one', () => {
    // A Friday after 19:00 moves on a week; before 19:00 it is that day.
    expect(releaseSlot(Date.parse('2027-01-08T20:00:00Z'), 0)).toBe('2027-01-15T19:00:00.000Z')
    expect(releaseSlot(Date.parse('2027-01-08T18:00:00Z'), 0)).toBe('2027-01-08T19:00:00.000Z')
    expect(releaseSlot(Date.parse('2027-01-04T12:00:00Z'), 1)).toBe('2027-01-15T19:00:00.000Z')
  })
})

describe('playback of episodes', () => {
  const kano = () => findTitle('kano-to-cairo')!

  it('refuses an episode that is not out with its release time', () => {
    const coming = kano().seasons[0]!.episodes[5]!
    let err: unknown
    try {
      playbackSession(kano(), coming.id)
    } catch (e) {
      err = e
    }
    expect(err).toMatchObject({
      status: 409,
      code: 'EPISODE_NOT_RELEASED',
      details: { releases_at: coming.releases_at },
    })
  })

  it('plays the first episode without an id, and offers only released episodes next', () => {
    const t = kano()
    const first = playbackSession(t, null)
    expect(first.episode?.id).toBe(t.seasons[0]!.episodes[0]!.id)
    const fourth = playbackSession(t, t.seasons[0]!.episodes[3]!.id)
    expect(fourth.next_episode).toBeNull()
  })
})

describe('the Studio mock', () => {
  it('lists seeded episodes as out or scheduled, with video ready', async () => {
    await asRole('admin')
    const t = await studioApi.title('kano-to-cairo')
    const eps = t.seasons[0]!.episodes
    expect(eps.map((e) => e.status)).toEqual([
      'published',
      'published',
      'published',
      'published',
      'scheduled',
      'scheduled',
    ])
    expect(eps.every((e) => e.video === 'ready')).toBe(true)
  })

  it('adds new episodes as drafts, keeps ids on edit, and blocks removing one with a video', async () => {
    await asRole('admin')
    const s = await studioApi.create({ title: 'Kitchen Wars', kind: 'series' })
    const added = await studioApi.update(s.id, {
      seasons: [
        {
          number: 1,
          episodes: [
            { id: 'new-1', number: 1, title: 'Pilot', runtime_min: 30 },
            { id: 'new-2', number: 2, title: 'Second', runtime_min: 30 },
          ],
        },
      ],
    })
    const [pilot, second] = added.seasons[0]!.episodes
    expect(pilot!.id).toMatch(/^ep_/)
    expect(pilot!.status).toBe('draft')
    expect(pilot!.video).toBe('none')

    // Release needs the episode's own cut.
    const early = await caught(studioApi.releaseEpisode(s.id, pilot!.id, { status: 'published' }))
    expect(early.code).toBe('VIDEO_NOT_READY')

    // A series' upload names its episode.
    expect((await caught(upload(s.id))).code).toBe('UPLOAD_EPISODE')
    expect((await caught(upload(s.id, 'ep_elsewhere'))).code).toBe('UPLOAD_EPISODE')
    const session = await upload(s.id, pilot!.id)
    expect(session.episode_id).toBe(pilot!.id)
    const job = await uploadFile(film(), session, { transport: (r) => send(r, false) })
    expect(job.episode).toMatchObject({ id: pilot!.id, season: 1, number: 1 })

    now += 3600_000 // processed
    const ready = (await studioApi.title(s.id)).seasons[0]!.episodes[0]!
    expect(ready.video).toBe('ready')
    expect(ready.job_id).toBe(job.id)

    // Renumbering keeps the ids; removing the one with a video is refused.
    const swapped = await studioApi.update(s.id, {
      seasons: [
        {
          number: 1,
          episodes: [
            { ...second!, number: 1 },
            { ...ready, number: 2 },
          ],
        },
      ],
    })
    expect(swapped.seasons[0]!.episodes.map((e) => e.id)).toEqual([second!.id, pilot!.id])
    expect(swapped.seasons[0]!.episodes[1]!.job_id).toBe(job.id)
    const gone = await caught(
      studioApi.update(s.id, { seasons: [{ number: 1, episodes: [{ ...second!, number: 1 }] }] }),
    )
    expect(gone.code).toBe('STATUS_CONFLICT')

    // Scheduled needs a future time; then the clock passing it makes it out.
    const past = await caught(
      studioApi.releaseEpisode(s.id, pilot!.id, {
        status: 'scheduled',
        publish_at: new Date(now - 1000).toISOString(),
      }),
    )
    expect(past.code).toBe('VALIDATION_ERROR')
    const at = new Date(now + 86_400_000).toISOString()
    const planned = await studioApi.releaseEpisode(s.id, pilot!.id, {
      status: 'scheduled',
      publish_at: at,
    })
    const ep = planned.seasons[0]!.episodes.find((e) => e.id === pilot!.id)!
    expect(ep).toMatchObject({ status: 'scheduled', publish_at: at })
    now += 2 * 86_400_000
    const later = (await studioApi.title(s.id)).seasons[0]!.episodes.find((e) => e.id === pilot!.id)
    expect(later).toMatchObject({ status: 'published', publish_at: null })
  })

  it('lets only editors change releases on a title viewers can see', async () => {
    await asRole('creator')
    const err = await caught(
      studioApi.releaseEpisode('kano-to-cairo', 'x', { status: 'draft' }).catch((e) => {
        throw e
      }),
    )
    // Creators don't see seeded titles at all; a published title is out of their reach.
    expect(err.status).toBe(404)
  })
})

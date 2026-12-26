import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ApiError, api } from '@/lib/api/client'
import type { PlaybackRendition, PlaybackSource, TitleDetail } from '@/lib/api/types'
import { PERSONAL_BECAUSE, PERSONAL_CONTINUE, personalFlags } from '@/lib/home-personal'
import {
  formatGbPerHour,
  gbPerHour,
  heightCap,
  levelCapIndex,
  modeEstimate,
  topRendition,
} from '@/lib/player/quality'
import { resumeTarget } from '@/lib/player/resume'
import { decodesSmoothly, pickSource } from '@/lib/player/source'
import { formatClock, spokenClock, timeLeft } from '@/lib/player/time'
import {
  continueWatching,
  isFinished,
  type ProgressEntry,
  resumeFrom,
  useProgress,
} from '@/lib/store/progress'
import { findTitle } from '@/mocks/data/catalogue'
import {
  TRANSLATION_DELAY_MS,
  playbackSession,
  requestTranslation,
  resetTranslations,
} from '@/mocks/data/playback'
import { SAMPLE_MEDIA } from '@/mocks/data/sample-media'
import { sortTracks } from '@/components/player/PlayerMenus'
import { spriteCell } from '@/components/player/SeekBar'

const title = (slug: string): TitleDetail => {
  const t = findTitle(slug)
  if (!t) throw new Error(`no seed title ${slug}`)
  return t
}
const MOVIE = title('okada-kings')
const SERIES = title('danfo-diaries')
const MEMBERS_ONLY = title('owambe-season')

const R = (codec: 'h264' | 'av1', height: number, kbps: number): PlaybackRendition => ({
  codec,
  height,
  average_bps: kbps * 1000,
  peak_bps: kbps * 2000,
})
const LADDER = [R('h264', 240, 100), R('h264', 360, 150), R('h264', 720, 300), R('av1', 1080, 250)]

describe('data modes', () => {
  it('cap renditions per mode, and Auto follows the network hint', () => {
    expect(heightCap('saver', false)).toBe(360)
    expect(heightCap('standard', false)).toBe(720)
    expect(heightCap('high', false)).toBe(1080)
    expect(heightCap('best', false)).toBe(Number.POSITIVE_INFINITY)
    expect(heightCap('auto', false)).toBe(Number.POSITIVE_INFINITY)
    expect(heightCap('auto', true)).toBe(360)
  })

  it('pick the tallest rendition within the cap, or the smallest when none fits', () => {
    expect(topRendition(LADDER, 'h264', 360)?.height).toBe(360)
    expect(topRendition(LADDER, 'h264', 200)?.height).toBe(240)
    expect(topRendition(LADDER, 'h264', Infinity)?.height).toBe(720)
    expect(topRendition(LADDER, 'av1', 720)?.height).toBe(1080)
    expect(topRendition([], 'h264', 720)).toBeNull()
  })

  it('estimate data per hour from the measured average bitrate', () => {
    expect(gbPerHour(1_000_000)).toBeCloseTo(0.45)
    expect(formatGbPerHour(2.25)).toBe('2.3 GB/h')
    expect(formatGbPerHour(0.45)).toBe('0.45 GB/h')
    expect(formatGbPerHour(0.0675)).toBe('68 MB/h')
    expect(modeEstimate(LADDER, 'h264', 'saver', false)).toBe('up to 68 MB/h')
    expect(modeEstimate(LADDER, 'h264', 'best', false)).toBe('up to 0.14 GB/h')
  })

  it('map a height cap to an hls.js level cap index', () => {
    const levels = [240, 360, 480, 720].map((height) => ({ height }))
    expect(levelCapIndex(levels, Infinity)).toBe(-1)
    expect(levelCapIndex(levels, 360)).toBe(1)
    expect(levelCapIndex(levels, 720)).toBe(3)
    expect(levelCapIndex(levels, 100)).toBe(0)
  })
})

describe('source selection', () => {
  const sources: PlaybackSource[] = [
    { codec: 'h264', url: '/h264.m3u8', codecs: 'avc1.42c01f,mp4a.40.2' },
    { codec: 'av1', url: '/av1.m3u8', codecs: 'av01.0.08M.08,opus' },
  ]
  const probe = (info: Partial<MediaCapabilitiesDecodingInfo>, supported = true) => ({
    isTypeSupported: () => supported,
    decodingInfo: async () =>
      ({
        supported: true,
        smooth: true,
        powerEfficient: true,
        ...info,
      }) as MediaCapabilitiesDecodingInfo,
  })

  it('serves AV1 only when decoding is smooth and power-efficient', async () => {
    expect((await pickSource(sources, probe({}))).codec).toBe('av1')
    expect((await pickSource(sources, probe({ powerEfficient: false }))).codec).toBe('h264')
    expect((await pickSource(sources, probe({ smooth: false }))).codec).toBe('h264')
    expect((await pickSource(sources, probe({}, false))).codec).toBe('h264')
    expect((await pickSource(sources, null)).codec).toBe('h264')
  })

  it('treats a failing capability query as no', async () => {
    const failing = {
      isTypeSupported: () => true,
      decodingInfo: () => Promise.reject(new Error('unsupported config')),
    }
    expect(await decodesSmoothly(sources[1] as PlaybackSource, failing)).toBe(false)
  })
})

describe('player clock', () => {
  it('formats times and time left', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(247)).toBe('4:07')
    expect(formatClock(3903)).toBe('1:05:03')
    expect(formatClock(Number.NaN)).toBe('0:00')
    expect(spokenClock(3661)).toBe('1 hour 1 minute 1 second')
    expect(timeLeft(20)).toBe('Less than a minute left')
    expect(timeLeft(720)).toBe('12 min left')
    expect(timeLeft(3840)).toBe('1 h 4 min left')
  })

  it('finds the seek-preview sprite cell for a time', () => {
    const sprite = { url: '', interval_sec: 2, columns: 10, count: 30, width: 160, height: 90 }
    expect(spriteCell(sprite, 0)).toEqual({ url: '', x: -0, y: -0 })
    expect(spriteCell(sprite, 25)).toEqual({ url: '', x: -320, y: -90 })
    expect(spriteCell(sprite, 999)).toEqual({ url: '', x: -1440, y: -180 })
    // Long films: tiles continue on the next sheet of columns x rows.
    const sheets = { ...sprite, rows: 2, sheets: ['a.jpg', 'b.jpg'], count: 40 }
    expect(spriteCell(sheets, 38)).toEqual({ url: 'a.jpg', x: -1440, y: -90 })
    expect(spriteCell(sheets, 40)).toEqual({ url: 'b.jpg', x: -0, y: -0 })
  })
})

const entry = (over: Partial<ProgressEntry>): ProgressEntry => ({
  title_id: MOVIE.id,
  slug: MOVIE.slug,
  kind: 'movie',
  episode: null,
  next_episode: null,
  position_sec: 30,
  duration_sec: 60,
  finished: false,
  updated_at: '2026-12-20T10:00:00.000Z',
  episodes: {},
  ...over,
})

describe('watch progress', () => {
  afterEach(() => useProgress.getState().clear())

  it('counts reaching the credits (or 95% without them) as finished', () => {
    expect(isFinished(49, 60, 50)).toBe(false)
    expect(isFinished(50, 60, 50)).toBe(true)
    expect(isFinished(56, 60, null)).toBe(false)
    expect(isFinished(57, 60, null)).toBe(true)
    expect(isFinished(10, 0, null)).toBe(false)
  })

  it('resumes from the saved position unless finished or barely begun', () => {
    expect(resumeFrom(undefined)).toBe(0)
    expect(resumeFrom({ position_sec: 5, finished: false })).toBe(0)
    expect(resumeFrom({ position_sec: 42, finished: false })).toBe(42)
    expect(resumeFrom({ position_sec: 58, finished: true })).toBe(0)
  })

  it('records per-episode progress and hands a finished episode to the next one', () => {
    const [e1, e2] = SERIES.seasons[0]?.episodes ?? []
    if (!e1 || !e2) throw new Error('series needs two episodes')
    const ref = (e: typeof e1) => ({ id: e.id, season: 1, number: e.number, title: e.title })
    useProgress.getState().record({
      title_id: SERIES.id,
      slug: SERIES.slug,
      kind: 'series',
      episode: ref(e1),
      next_episode: ref(e2),
      position_sec: 51,
      duration_sec: 60,
      credits_start: 50,
    })
    const saved = useProgress.getState().entries[0]
    expect(saved?.finished).toBe(true)
    expect(saved?.episodes[e1.id]).toEqual({ position_sec: 51, duration_sec: 60, finished: true })
    const [item] = continueWatching(useProgress.getState().entries)
    expect(item?.episode?.id).toBe(e2.id)
    expect(item?.progress).toBe(0)
    expect(resumeTarget(SERIES, saved)).toMatchObject({
      label: 'Play S1:E2',
      href: `/watch/${SERIES.slug}?episode=${encodeURIComponent(e2.id)}`,
    })
  })

  it('lists unfinished titles most recent first and drops finished movies', () => {
    const items = continueWatching([
      entry({ title_id: 'a', updated_at: '2026-12-20T10:00:00.000Z' }),
      entry({ title_id: 'b', updated_at: '2026-12-21T10:00:00.000Z' }),
      entry({ title_id: 'c', finished: true, position_sec: 59 }),
      entry({ title_id: 'd', position_sec: 3 }),
    ])
    expect(items.map((i) => i.title_id)).toEqual(['b', 'a'])
    expect(items[0]?.progress).toBe(0.5)
    expect(items[0]?.remaining_sec).toBe(30)
  })

  it('offers Resume for an unfinished movie and a plain Play otherwise', () => {
    expect(resumeTarget(MOVIE, entry({}))).toMatchObject({
      label: 'Resume',
      href: `/watch/${MOVIE.slug}`,
      progress: 0.5,
    })
    expect(resumeTarget(MOVIE, entry({ finished: true, position_sec: 59 }))).toBeNull()
    expect(resumeTarget(MOVIE, undefined)).toBeNull()
    expect(resumeTarget(MOVIE, entry({ title_id: 'other' }))).toBeNull()
  })
})

describe("Home's personal rows predicate", () => {
  const raw = (entries: unknown[]) => JSON.stringify({ state: { entries }, version: 1 })

  it('agrees with continueWatching on when Continue watching has items', () => {
    const cases: ProgressEntry[][] = [
      [],
      [entry({})],
      [entry({ position_sec: 3 })],
      [entry({ finished: true, position_sec: 59 })],
      [
        entry({
          kind: 'series',
          finished: true,
          next_episode: { id: 'x', season: 1, number: 2, title: 'Next' },
        }),
      ],
    ]
    for (const entries of cases) {
      const flags = personalFlags(raw(entries))
      expect(Boolean(flags & PERSONAL_CONTINUE)).toBe(continueWatching(entries).length > 0)
      expect(Boolean(flags & PERSONAL_BECAUSE)).toBe(entries.length > 0)
    }
  })

  it('treats missing or corrupt storage as no rows', () => {
    expect(personalFlags(null)).toBe(0)
    expect(personalFlags('not json')).toBe(0)
    expect(personalFlags('{"state":{"entries":"nope"}}')).toBe(0)
  })
})

describe('mock playback authorization', () => {
  afterEach(() => resetTranslations())

  it('refuses guests on titles without the guest playback licence flag', () => {
    expect(MEMBERS_ONLY.guest_playback_allowed).toBe(false)
    expect(() => playbackSession(MEMBERS_ONLY, null)).toThrow(
      expect.objectContaining({ status: 401, code: 'GUEST_NOT_ALLOWED' }),
    )
  })

  it('returns signed, expiring sources, both ladders and measured renditions', () => {
    const now = Date.UTC(2026, 11, 20, 18)
    const s = playbackSession(MOVIE, null, now)
    expect(s.sources.map((x) => x.codec)).toEqual(['h264', 'av1'])
    for (const src of s.sources) expect(src.url).toContain('expires=')
    expect(Date.parse(s.expires_at) - now).toBe(15 * 60_000)
    expect(s.renditions.filter((r) => r.codec === 'h264').map((r) => r.height)).toEqual([
      240, 360, 480, 720,
    ])
    expect(s.episode).toBeNull()
    expect(s.markers.recap).toBeNull()
  })

  it('picks the first episode of a series, links the next, and adds a recap after episode 1', () => {
    const first = playbackSession(SERIES, null)
    expect(first.episode?.number).toBe(1)
    expect(first.next_episode?.number).toBe(2)
    expect(first.markers.recap).toBeNull()
    const second = playbackSession(SERIES, first.next_episode?.id ?? null)
    expect(second.episode?.number).toBe(2)
    expect(second.markers.recap).toEqual([...SAMPLE_MEDIA.markers.recap])
    expect(() => playbackSession(SERIES, 'nope')).toThrow(
      expect.objectContaining({ code: 'EPISODE_NOT_FOUND' }),
    )
    expect(() => playbackSession(MOVIE, 'nope')).toThrow(
      expect.objectContaining({ code: 'EPISODE_NOT_FOUND' }),
    )
  })

  it('prepares a translation without blocking, then caches it for every later session', () => {
    const t0 = 1_000_000
    expect(playbackSession(MOVIE, null, t0).translatable_languages.map((l) => l.language)).toEqual([
      'es',
      'pt',
      'de',
    ])
    expect(requestTranslation(MOVIE, 'es', t0)).toMatchObject({
      status: 'preparing',
      track: null,
      retry_after_sec: 3,
    })
    const ready = requestTranslation(MOVIE, 'es', t0 + TRANSLATION_DELAY_MS)
    expect(ready).toMatchObject({ status: 'ready', track: { language: 'es', source: 'auto' } })
    const later = playbackSession(MOVIE, null, t0 + TRANSLATION_DELAY_MS)
    expect(later.subtitles.map((t) => t.language)).toContain('es')
    expect(later.translatable_languages.map((l) => l.language)).not.toContain('es')
    expect(() => requestTranslation(MOVIE, 'xx', t0)).toThrow(
      expect.objectContaining({ status: 422, code: 'SUBTITLE_LANGUAGE_UNAVAILABLE' }),
    )
  })

  it('serves the contract through the API client', async () => {
    const s = await api.playback(MOVIE.slug)
    expect(s.title_id).toBe(MOVIE.id)
    await expect(api.playback(MEMBERS_ONLY.slug)).rejects.toMatchObject({
      status: 401,
      code: 'GUEST_NOT_ALLOWED',
    } satisfies Partial<ApiError>)
    await expect(api.playback('no-such-title')).rejects.toMatchObject({ code: 'TITLE_NOT_FOUND' })
  })
})

describe('subtitle tracks and sample media', () => {
  it('orders the CC menu official, reviewed, then auto', () => {
    const t = (language: string, source: 'official' | 'reviewed' | 'auto', label = language) => ({
      language,
      label,
      source,
      url: '',
    })
    expect(
      sortTracks([t('fr', 'auto'), t('es', 'reviewed'), t('en', 'official'), t('de', 'auto')]).map(
        (x) => x.language,
      ),
    ).toEqual(['en', 'es', 'de', 'fr'])
  })

  it('ships every file the mock sessions point at', () => {
    const pub = join(process.cwd(), 'public')
    const s = playbackSession(MOVIE, null)
    for (const src of s.sources)
      expect(existsSync(join(pub, src.url.split('?')[0] ?? ''))).toBe(true)
    for (const track of s.subtitles) expect(existsSync(join(pub, track.url))).toBe(true)
    for (const l of s.translatable_languages) {
      expect(existsSync(join(pub, `media/sample/subs/${l.language}.vtt`))).toBe(true)
    }
    expect(existsSync(join(pub, s.thumbnails!.url))).toBe(true)
    for (const src of MOVIE.trailer?.sources ?? [])
      expect(existsSync(join(pub, src.url))).toBe(true)
    // AV1 variants declare their codecs, so players can choose a ladder before downloading.
    const av1 = readFileSync(join(pub, 'media/sample/av1/master.m3u8'), 'utf8')
    expect(av1.match(/CODECS="av01/g)?.length).toBe(SAMPLE_MEDIA.renditions.av1.length)
  })
})

describe('continueTitle', () => {
  it('names the profile, and falls back for guests', async () => {
    const { continueTitle } = await import('@/components/home/HomePersonalRows')
    expect(continueTitle('Ada')).toBe('Continue watching for Ada')
    expect(continueTitle('  ')).toBe('Continue watching')
    expect(continueTitle(null)).toBe('Continue watching')
  })
})

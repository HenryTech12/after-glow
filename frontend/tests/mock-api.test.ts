import { describe, expect, it } from 'vitest'

import { API_MODE, ApiError, api, apiGet, buildPath, isRetryable } from '@/lib/api/client'
import { PALETTES } from '@/lib/art/palettes'
import { decodeCursor, encodeCursor, fold, matchScore } from '@/mocks/data/catalogue'
import { SEED_TITLES } from '@/mocks/data/seed'

describe('seed catalogue', () => {
  it('has about 40 original titles with unique slugs and known palettes', () => {
    expect(SEED_TITLES.length).toBeGreaterThanOrEqual(40)
    expect(new Set(SEED_TITLES.map((t) => t.slug)).size).toBe(SEED_TITLES.length)
    for (const t of SEED_TITLES) expect(PALETTES[t.art.palette ?? '']).toBeDefined()
  })

  it('is global with strong African representation', () => {
    const countries = new Set(SEED_TITLES.map((t) => t.country))
    for (const c of ['NG', 'US', 'IN', 'KR', 'JP', 'CN', 'GB']) expect(countries).toContain(c)
    const african = SEED_TITLES.filter((t) =>
      ['NG', 'GH', 'KE', 'ZA', 'SN', 'ML'].includes(t.country),
    )
    expect(african.length / SEED_TITLES.length).toBeGreaterThan(0.3)
  })

  it('gives every series at least one season of episodes', () => {
    for (const t of SEED_TITLES.filter((s) => s.kind === 'series')) {
      expect(t.seasons?.length).toBeGreaterThan(0)
    }
  })
})

describe('api client in mock mode', () => {
  it('defaults to mock mode without NEXT_PUBLIC_API_MODE=live', () => {
    expect(API_MODE).toBe('mock')
  })

  it('builds query strings, skipping empty values and joining lists', () => {
    expect(buildPath('/titles', { kind: 'movie', genre: '', ids: ['a', 'b'], x: undefined })).toBe(
      '/api/v1/titles?kind=movie&ids=a%2Cb',
    )
  })

  it('serves the home feed with hero, Top 10 and rows', async () => {
    const home = await api.home()
    expect(home.hero).toHaveLength(3)
    expect(home.top10.items.map((i) => i.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(home.top10.country).toBe('NG')
    expect(home.rows.find((r) => r.slug === 'nollywood-spotlight')?.items.length).toBeGreaterThan(5)
    for (const row of home.rows) expect(row.items.length).toBeGreaterThan(0)
  })

  it('looks up a title by slug or id with the same result', async () => {
    const bySlug = await api.title('eko-nights')
    const byId = await api.title(bySlug.id)
    expect(byId.slug).toBe('eko-nights')
    expect(bySlug.kind).toBe('series')
    expect(bySlug.seasons.length).toBe(3)
    expect(bySlug.reaction_heat.every((v) => v >= 0 && v <= 1)).toBe(true)
  })

  it('returns the contract error shape for an unknown title', async () => {
    const err = await api.title('no-such-film').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 404, code: 'TITLE_NOT_FOUND' })
    expect((err as ApiError).requestId).toMatch(/^req_mock_/)
    expect(isRetryable(err)).toBe(false)
  })

  it('rejects invalid parameters with VALIDATION_ERROR', async () => {
    await expect(apiGet('/titles', { kind: 'podcast' })).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
    })
    await expect(apiGet('/titles', { cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'INVALID_CURSOR',
    })
  })

  it('answers unregistered routes with a 404 instead of hanging', async () => {
    await expect(apiGet('/nothing-here')).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })
})

describe('browse filters and cursor pagination', () => {
  it('walks every page exactly once', async () => {
    const seen: string[] = []
    let cursor: string | undefined
    for (let i = 0; i < 10; i++) {
      const page = await api.titles({ limit: 7, cursor })
      seen.push(...page.items.map((t) => t.id))
      if (!page.next_cursor) break
      cursor = page.next_cursor
    }
    expect(seen).toHaveLength(SEED_TITLES.length)
    expect(new Set(seen).size).toBe(SEED_TITLES.length)
  })

  it('filters by kind, genre, country, subtitles, year and rating', async () => {
    const anime = await api.titles({ genre: 'anime', limit: 50 })
    expect(anime.items.length).toBeGreaterThan(3)
    expect(anime.items.every((t) => t.genres.some((g) => g.slug === 'anime'))).toBe(true)

    const ngSeries = await api.titles({ kind: 'series', country: 'NG', limit: 50 })
    expect(ngSeries.items.every((t) => t.kind === 'series' && t.country === 'NG')).toBe(true)

    const yoSubs = await api.titles({ subtitles: 'yo', year_from: 2025, min_rating: 4, limit: 50 })
    expect(yoSubs.items.length).toBeGreaterThan(0)
    for (const t of yoSubs.items) {
      expect(t.subtitle_languages).toContain('yo')
      expect(t.year).toBeGreaterThanOrEqual(2025)
      expect(t.rating).toBeGreaterThanOrEqual(4)
    }
  })

  it('sorts by rating and returns an empty page when nothing matches', async () => {
    const page = await api.titles({ sort: 'rating', limit: 50 })
    const ratings = page.items.map((t) => t.rating)
    expect(ratings).toEqual([...ratings].sort((a, b) => b - a))
    const none = await api.titles({ genre: 'western', country: 'JP' })
    expect(none).toEqual({ items: [], next_cursor: null })
  })

  it('keeps the caller order for batch id lookups', async () => {
    const page = await api.titles({ ids: ['saffron-rhythm', 'okada-kings', 'eko-nights'] })
    expect(page.items.map((t) => t.slug)).toEqual(['saffron-rhythm', 'okada-kings', 'eko-nights'])
  })

  it('encodes cursors opaquely and rejects tampering', () => {
    expect(decodeCursor(encodeCursor(14))).toBe(14)
    expect(decodeCursor('bad!')).toBeNull()
    expect(decodeCursor(undefined)).toBe(0)
  })
})

describe('typo-tolerant search', () => {
  it('folds diacritics and case', () => {
    expect(fold('Kōri Yorùbá')).toBe('kori yoruba')
    expect(matchScore('kori', 'The Lantern Fox of Kōri')).toBeGreaterThanOrEqual(0.9)
  })

  it('finds exact and prefix matches first', async () => {
    const res = await api.search('okada')
    expect(res.close_matches).toBe(false)
    const first = res.items[0]
    expect(first?.type === 'title' && first.title.slug).toBe('okada-kings')
  })

  it('tolerates typos and reports close matches', async () => {
    const res = await api.search('harmatan leters')
    expect(res.close_matches).toBe(true)
    const first = res.items[0]
    expect(first?.type === 'title' && first.title.slug).toBe('harmattan-letters')
  })

  it('searches people, genres and moods too', async () => {
    const person = await api.search('Hauwa Danjuma')
    expect(person.items[0]).toMatchObject({ type: 'person', known_for: ['Harmattan Letters'] })
    expect(
      person.items.some((h) => h.type === 'title' && h.title.slug === 'harmattan-letters'),
    ).toBe(true)
    const genre = await api.search('anime')
    expect(genre.items.some((h) => h.type === 'genre' && h.genre.slug === 'anime')).toBe(true)
    const mood = await api.search('cosy')
    expect(mood.items.some((h) => h.type === 'mood' && h.mood.slug === 'cosy')).toBe(true)
  })

  it('returns nothing for nonsense and for an empty query', async () => {
    expect((await api.search('zzqxjv')).items).toEqual([])
    expect(await api.search('   ')).toEqual({ query: '', items: [], close_matches: false })
  })
})

describe('title extras', () => {
  it('suggests similar titles that exclude the title itself', async () => {
    const page = await api.similar('okada-kings')
    expect(page.items.length).toBeGreaterThan(5)
    expect(page.items.some((t) => t.slug === 'okada-kings')).toBe(false)
  })

  it('serves reviews with at least one spoiler-flagged review', async () => {
    const page = await api.reviews('harmattan-letters')
    expect(page.items.length).toBeGreaterThanOrEqual(3)
    expect(page.items.some((r) => r.spoiler)).toBe(true)
    for (const r of page.items) expect(r.rating).toBeGreaterThanOrEqual(1)
  })
})

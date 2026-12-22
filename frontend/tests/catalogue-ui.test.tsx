import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { toQuery } from '@/components/browse/BrowseView'
import { sortList } from '@/components/mylist/MyListView'
import { SectionErrorBoundary } from '@/components/ui/SectionErrorBoundary'
import type { TitleSummary } from '@/lib/api/types'
import { artSeed, formatRuntime, metaLine } from '@/lib/catalogue'
import { useRecentSearches } from '@/lib/store/recentSearches'
import { rehydrateWatchlist, useWatchlist } from '@/lib/store/watchlist'
import { allTitles } from '@/mocks/data/catalogue'

const titles = allTitles()
const bySlug = (slug: string) => titles.find((t) => t.slug === slug) as TitleSummary

describe('catalogue helpers', () => {
  it('formats runtimes and metadata lines', () => {
    expect(formatRuntime(45)).toBe('45 min')
    expect(formatRuntime(120)).toBe('2 h')
    expect(formatRuntime(112)).toBe('1 h 52 min')
    expect(metaLine(bySlug('okada-kings'))).toBe('2026 · Thriller · 1 h 52 min')
    expect(metaLine(bySlug('eko-nights'))).toBe('2025 · Crime · 3 seasons')
  })

  it('maps a title to its art seed', () => {
    expect(artSeed(bySlug('okada-kings'))).toMatchObject({
      slug: 'okada-kings',
      title: 'Okada Kings',
      scene: 'city',
      palette: 'lagos-dusk',
    })
  })
})

describe('browse URL → API query', () => {
  it('reads filters and ignores unknown values', () => {
    const q = toQuery(
      new URLSearchParams('genre=drama&country=NG&year=older&rating=4.5&length=999&sort=bogus'),
      {},
    )
    expect(q).toMatchObject({ genre: 'drama', country: 'NG', year_to: 2023, min_rating: 4.5 })
    expect(q.year_from).toBeUndefined()
    expect(q.max_runtime).toBeUndefined()
    expect(q.sort).toBeUndefined()
  })

  it('applies the page preset over the URL', () => {
    const q = toQuery(new URLSearchParams('kind=movie&genre=drama&year=2025'), {
      kind: 'series',
      genre: 'anime',
    })
    expect(q).toMatchObject({ kind: 'series', genre: 'anime', year_from: 2025, year_to: 2025 })
  })
})

describe('my list sorting', () => {
  const items = ['okada-kings', 'eko-nights', 'saffron-rhythm'].map(bySlug)
  const added = new Map([
    [bySlug('okada-kings').id, '2026-12-01T00:00:00Z'],
    [bySlug('eko-nights').id, '2026-12-03T00:00:00Z'],
    [bySlug('saffron-rhythm').id, '2026-12-02T00:00:00Z'],
  ])
  it('sorts by recently added, title and rating, and filters by type', () => {
    expect(sortList(items, added, 'added', 'all').map((t) => t.slug)).toEqual([
      'eko-nights',
      'saffron-rhythm',
      'okada-kings',
    ])
    expect(sortList(items, added, 'title', 'all').map((t) => t.slug)).toEqual([
      'eko-nights',
      'okada-kings',
      'saffron-rhythm',
    ])
    expect(sortList(items, added, 'rating', 'movie').map((t) => t.slug)).toEqual([
      'okada-kings',
      'saffron-rhythm',
    ])
  })
})

describe('device watchlist', () => {
  it('toggles, persists and survives a reload', async () => {
    await rehydrateWatchlist()
    expect(useWatchlist.getState().toggle('ttl_a')).toBe(true)
    expect(useWatchlist.getState().has('ttl_a')).toBe(true)
    expect(JSON.parse(localStorage.getItem('afterglow:watchlist') ?? '{}').state.items[0].id).toBe(
      'ttl_a',
    )
    expect(useWatchlist.getState().toggle('ttl_a')).toBe(false)
    expect(useWatchlist.getState().items).toEqual([])
  })

  it('discards malformed stored data instead of crashing', async () => {
    localStorage.setItem(
      'afterglow:watchlist',
      JSON.stringify({
        state: { items: [{ id: 1 }, 'x', { id: 'ok', added_at: 'now' }] },
        version: 1,
      }),
    )
    await rehydrateWatchlist()
    expect(useWatchlist.getState().items).toEqual([{ id: 'ok', added_at: 'now' }])
    useWatchlist.getState().clear()
  })
})

describe('recent searches', () => {
  it('keeps the newest first, de-duplicates case-insensitively and caps at 8', () => {
    const { add } = useRecentSearches.getState()
    for (let i = 0; i < 10; i++) add(`query ${i}`)
    add('QUERY 9')
    add('   ')
    const items = useRecentSearches.getState().items
    expect(items).toHaveLength(8)
    expect(items[0]).toBe('QUERY 9')
    expect(items.filter((i) => i.toLowerCase() === 'query 9')).toHaveLength(1)
    useRecentSearches.getState().clear()
  })
})

describe('SectionErrorBoundary retry', () => {
  it('re-mounts the section when Retry is pressed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = true
    function Flaky() {
      if (fail) throw new Error('boom')
      return <p>Row loaded</p>
    }
    render(
      <SectionErrorBoundary name="Anime">
        <Flaky />
      </SectionErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Anime could not load')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByText('Row loaded')).toBeInTheDocument()
  })
})

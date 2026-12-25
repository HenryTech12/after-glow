'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import { useAfterIdle } from '@/lib/hooks/useAfterIdle'
import { qk } from '@/lib/api/keys'
import type { Facets, TitleSummary } from '@/lib/api/types'
import {
  type BrowsePreset,
  type FilterKey,
  type FirstPage,
  FILTER_KEYS,
  LENGTHS,
  RATINGS,
  SORTS,
  YEARS,
  sameQuery,
  toQuery,
} from '@/lib/browse'
import { type InfiniteState, useLiveModule } from '@/lib/live-state'

interface SelectFilterProps {
  label: string
  name: FilterKey
  value: string
  anyLabel: string
  options: { value: string; label: string }[]
  onChange: (name: FilterKey, value: string) => void
}

function SelectFilter({ label, name, value, anyLabel, options, onChange }: SelectFilterProps) {
  const id = useId()
  const active = value !== ''
  return (
    <div className="flex shrink-0 flex-col">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select
        id={id}
        name={name}
        value={value}
        onChange={(e) => onChange(name, e.target.value)}
        className={`min-h-11 rounded-full border px-4 text-sm ${
          active ? 'border-accent bg-accent/15 text-text' : 'border-border bg-surface-2 text-text-2'
        }`}
      >
        <option value="">{anyLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  )
}

export interface BrowseViewProps {
  heading: string
  description?: string
  preset?: BrowsePreset
  /** Show the Movies/Series toggle and mood chips (Discover). */
  showKind?: boolean
  initialFacets: Facets
  /** Results for the URL's filters, rendered on the server so the grid is in the HTML. */
  firstPage?: FirstPage
}

// Cards stay near 240 px wide (D-070): wide screens get more columns, up to nine, and the grid
// stops growing at nine 240 px columns. Breakpoints 3xl/4xl/5xl (1600, 1940, 2200 px) are in
// globals.css. Kept in step with the card image's `sizes`.
const COLUMNS =
  'grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 3xl:grid-cols-7 4xl:grid-cols-8 5xl:grid-cols-9 max-w-[2256px]'

export function BrowseView({
  heading,
  description,
  preset = {},
  showKind = false,
  initialFacets,
  firstPage,
}: BrowseViewProps) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const query = useMemo(
    () => toQuery(new URLSearchParams(params.toString()), preset),
    [params, preset],
  )

  // Facets only change with the catalogue, so the server's copy is the one to use.
  const facets = initialFacets

  // The server rendered the first page for the URL's filters. TanStack Query loads only once
  // the grid needs the client: other filters, the next page or a retry (D-057).
  const stateKey = JSON.stringify(query)
  const serverPage = firstPage && sameQuery(firstPage.query, query) ? firstPage.page : undefined
  const [more, setMore] = useState(0)
  const [retry, setRetry] = useState(0)
  const [engaged, setEngaged] = useState(false)
  if (!engaged && (!serverPage || more > 0 || retry > 0)) setEngaged(true)
  const live = useLiveModule(engaged)
  const [liveState, setLiveState] = useState<InfiniteState<TitleSummary> | null>(null)
  const onState = useCallback((s: InfiniteState<TitleSummary>) => setLiveState(s), [])
  const fetchTitles = useCallback(
    (cursor: string | undefined, signal: AbortSignal) => api.titles({ ...query, cursor }, signal),
    [query],
  )

  const current = liveState?.key === stateKey ? liveState : null
  const status = current?.status ?? (serverPage ? 'success' : live.failed ? 'error' : 'pending')
  const items = current?.items ?? serverPage?.items ?? []
  const hasNextPage = current ? current.hasNextPage : Boolean(serverPage?.next_cursor)
  const moreFailed = current ? current.isFetchNextPageError : more > 0 && live.failed
  const isFetchingNextPage = current
    ? current.isFetchingNextPage
    : more > 0 && !live.failed && Boolean(serverPage)
  const fetchNextPage = useCallback(() => {
    if (live.failed) live.retry()
    setMore((n) => n + 1)
  }, [live])
  const refetch = () => {
    if (live.failed) live.retry()
    setRetry((n) => n + 1)
  }

  // A filter or sort change is a navigation: the server renders that page (D-055), and the grid
  // dims at once so the tap has feedback while it comes.
  const [navigating, startNavigation] = useTransition()
  const navigate = (href: string) => startNavigation(() => router.replace(href, { scroll: false }))

  const setFilter = (name: FilterKey, value: string) => {
    const next = new URLSearchParams(params.toString())
    if (value) next.set(name, value)
    else next.delete(name)
    const qs = next.toString()
    navigate(qs ? `${pathname}?${qs}` : pathname)
  }

  const activeCount = FILTER_KEYS.filter((k) => k !== 'sort' && params.get(k)).length
  const clearAll = () => navigate(pathname)

  // Infinite scroll: fetch the next page when the sentinel nears the viewport (600 px ahead),
  // once the viewer has scrolled, wheeled, touched or pressed a key. Before that, the first page
  // fills a phone screen two to three times over, so the next one waits rather than spend data
  // and main-thread time during load (D-068). The exception is a screen the page does not fill
  // (a portrait monitor): with the sentinel on screen and nothing to scroll, the next page loads
  // after load and idle without input, again after each page until the screen is full (D-069).
  const idle = useAfterIdle()
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    if (scrolled) return
    const events = ['scroll', 'wheel', 'touchstart', 'keydown'] as const
    const on = () => setScrolled(true)
    for (const e of events) window.addEventListener(e, on, { passive: true, once: true })
    return () => {
      for (const e of events) window.removeEventListener(e, on)
    }
  }, [scrolled])
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasNextPage || isFetchingNextPage || moreFailed) return
    if (!scrolled) {
      if (!idle) return
      const box = el.getBoundingClientRect()
      const onScreen = box.top < window.innerHeight && box.bottom > 0
      const nothingToScroll = document.documentElement.scrollHeight <= window.innerHeight
      if (onScreen && nothingToScroll) fetchNextPage()
      return
    }
    if (typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) fetchNextPage()
      },
      { rootMargin: '600px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, moreFailed, fetchNextPage, scrolled, idle])

  const value = (k: FilterKey) => params.get(k) ?? ''

  return (
    <div className="page-gutter flex flex-col gap-5 pt-(--nav-height) pb-12">
      {live.mod ? (
        <live.mod.LiveInfinite
          queryKey={qk.titles(query)}
          stateKey={stateKey}
          queryFn={fetchTitles}
          firstPage={serverPage}
          more={more}
          retry={retry}
          onState={onState}
        />
      ) : null}
      <header className="flex flex-col gap-1 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">{heading}</h1>
        {description ? <p className="text-muted max-w-prose">{description}</p> : null}
      </header>

      {showKind ? (
        <div className="flex flex-col gap-3">
          <div role="group" aria-label="Type" className="flex flex-wrap gap-2">
            {[
              { value: '', label: 'All' },
              { value: 'movie', label: 'Movies' },
              { value: 'series', label: 'Series' },
            ].map((k) => (
              <button
                key={k.label}
                type="button"
                aria-pressed={value('kind') === k.value}
                onClick={() => setFilter('kind', k.value)}
                className="aria-pressed:bg-text aria-pressed:text-bg border-border text-text min-h-11 rounded-full border px-5 text-sm font-medium"
              >
                {k.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Mood" className="flex flex-wrap gap-2">
            {facets.moods.map((m) => (
              <button
                key={m.slug}
                type="button"
                aria-pressed={value('mood') === m.slug}
                onClick={() => setFilter('mood', value('mood') === m.slug ? '' : m.slug)}
                className="aria-pressed:border-gold aria-pressed:text-gold-text border-border text-text-2 min-h-11 rounded-full border px-4 text-sm"
              >
                {m.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div
        role="group"
        aria-label="Filters"
        // `relative` makes the row the containing block of the selects' visually hidden labels
        // (absolute): without it they escape the row's scroll clipping and widen the page.
        className="no-scrollbar relative -mx-(--page-gutter) flex gap-2 overflow-x-auto px-(--page-gutter) pb-1"
      >
        <SelectFilter
          label="Sort by"
          name="sort"
          value={value('sort')}
          anyLabel="Most popular"
          options={SORTS.filter((s) => s.value !== 'popular')}
          onChange={setFilter}
        />
        {preset.genre ? null : (
          <SelectFilter
            label="Genre"
            name="genre"
            value={value('genre')}
            anyLabel="All genres"
            options={facets.genres.map((g) => ({ value: g.slug, label: g.name }))}
            onChange={setFilter}
          />
        )}
        <SelectFilter
          label="Country or region"
          name="country"
          value={value('country')}
          anyLabel="All regions"
          options={facets.countries.map((c) => ({ value: c.code, label: c.name }))}
          onChange={setFilter}
        />
        <SelectFilter
          label="Audio language"
          name="language"
          value={value('language')}
          anyLabel="Any language"
          options={facets.languages.map((l) => ({ value: l.code, label: l.name }))}
          onChange={setFilter}
        />
        <SelectFilter
          label="Subtitles"
          name="subtitles"
          value={value('subtitles')}
          anyLabel="Any subtitles"
          options={facets.languages.map((l) => ({ value: l.code, label: `${l.name} subtitles` }))}
          onChange={setFilter}
        />
        <SelectFilter
          label="Year"
          name="year"
          value={value('year')}
          anyLabel="Any year"
          options={YEARS}
          onChange={setFilter}
        />
        <SelectFilter
          label="Rating"
          name="rating"
          value={value('rating')}
          anyLabel="Any rating"
          options={RATINGS}
          onChange={setFilter}
        />
        <SelectFilter
          label="Length"
          name="length"
          value={value('length')}
          anyLabel="Any length"
          options={LENGTHS}
          onChange={setFilter}
        />
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={clearAll}
            className="text-accent-text min-h-11 shrink-0 rounded-full px-4 text-sm font-medium"
          >
            Clear filters ({activeCount})
          </button>
        ) : null}
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {status === 'pending' || navigating ? 'Loading titles' : `${items.length} titles shown`}
      </p>

      {status === 'pending' ? (
        <ul className={`grid gap-3 ${COLUMNS}`} aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <li key={i}>
              <Skeleton className="aspect-[2/3]" />
            </li>
          ))}
        </ul>
      ) : status === 'error' ? (
        <ErrorState title="Titles didn’t load" onRetry={refetch} />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nothing matches those filters"
          description="Try fewer filters, or a different region or language."
          action={
            <button
              type="button"
              onClick={clearAll}
              className="bg-accent text-text min-h-11 rounded-full px-6 font-semibold"
            >
              Clear filters
            </button>
          }
        />
      ) : (
        <>
          <ul
            data-testid="browse-grid"
            aria-busy={navigating}
            className={`grid gap-3 transition-opacity ${COLUMNS} ${navigating ? 'opacity-50' : ''}`}
          >
            {items.map((t, i) => (
              <li key={t.id}>
                <TitleCard
                  title={t}
                  // Stable while the modal changes the URL, so its artwork can fly back to the card.
                  context="browse"
                  priority={i < 3}
                  sizes="(min-width: 2200px) 240px, (min-width: 1940px) 12vw, (min-width: 1600px) 14vw, (min-width: 1024px) 16vw, (min-width: 640px) 25vw, 33vw"
                />
              </li>
            ))}
          </ul>
          <div ref={sentinel} className="flex justify-center py-4">
            {hasNextPage ? (
              <button
                type="button"
                onClick={fetchNextPage}
                disabled={isFetchingNextPage}
                className="border-border text-text min-h-11 rounded-full border px-6 text-sm"
              >
                {isFetchingNextPage ? 'Loading more…' : 'Load more'}
              </button>
            ) : (
              <p className="text-muted text-sm">That’s everything.</p>
            )}
          </div>
          {moreFailed ? (
            <ErrorState title="More titles didn’t load" onRetry={fetchNextPage} />
          ) : null}
        </>
      )}
    </div>
  )
}

export function BrowseSkeleton({ heading }: { heading: string }) {
  return (
    <div className="page-gutter flex flex-col gap-5 pt-(--nav-height) pb-12" aria-busy="true">
      <h1 className="font-display pt-6 text-3xl font-extrabold md:text-4xl">{heading}</h1>
      <Skeleton className="h-11 w-full max-w-xl" />
      <div className={`grid gap-3 ${COLUMNS}`}>
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="aspect-[2/3]" />
        ))}
      </div>
    </div>
  )
}

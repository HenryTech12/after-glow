'use client'

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useId, useMemo, useRef } from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import { qk } from '@/lib/api/query'
import type { Facets } from '@/lib/api/types'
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

  const facets = useQuery({
    queryKey: qk.facets,
    queryFn: ({ signal }) => api.facets(signal),
    initialData: initialFacets,
  }).data

  const results = useInfiniteQuery({
    queryKey: qk.titles(query),
    queryFn: ({ pageParam, signal }) => api.titles({ ...query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    // The server's page for these filters; a filter change starts a fresh query.
    initialData:
      firstPage && sameQuery(firstPage.query, query)
        ? { pages: [firstPage.page], pageParams: [undefined] }
        : undefined,
  })

  const setFilter = (name: FilterKey, value: string) => {
    const next = new URLSearchParams(params.toString())
    if (value) next.set(name, value)
    else next.delete(name)
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  const activeCount = FILTER_KEYS.filter((k) => k !== 'sort' && params.get(k)).length
  const clearAll = () => router.replace(pathname, { scroll: false })

  // Infinite scroll: fetch the next page when the sentinel nears the viewport.
  const sentinel = useRef<HTMLDivElement>(null)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = results
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasNextPage || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage()
      },
      { rootMargin: '600px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  const items = results.data?.pages.flatMap((p) => p.items) ?? []
  const value = (k: FilterKey) => params.get(k) ?? ''

  return (
    <div className="page-gutter flex flex-col gap-5 pt-(--nav-height) pb-12">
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
        className="no-scrollbar -mx-(--page-gutter) flex gap-2 overflow-x-auto px-(--page-gutter) pb-1"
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
        {results.isPending ? 'Loading titles' : `${items.length} titles shown`}
      </p>

      {results.isPending ? (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <li key={i}>
              <Skeleton className="aspect-[2/3]" />
            </li>
          ))}
        </ul>
      ) : results.isError ? (
        <ErrorState title="Titles didn’t load" onRetry={() => void results.refetch()} />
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
            className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6"
          >
            {items.map((t, i) => (
              <li key={t.id}>
                <TitleCard
                  title={t}
                  // Stable while the modal changes the URL, so its artwork can fly back to the card.
                  context="browse"
                  priority={i < 3}
                  sizes="(min-width: 1024px) 16vw, (min-width: 640px) 25vw, 33vw"
                />
              </li>
            ))}
          </ul>
          <div ref={sentinel} className="flex justify-center py-4">
            {hasNextPage ? (
              <button
                type="button"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                className="border-border text-text min-h-11 rounded-full border px-6 text-sm"
              >
                {isFetchingNextPage ? 'Loading more…' : 'Load more'}
              </button>
            ) : (
              <p className="text-muted text-sm">That’s everything.</p>
            )}
          </div>
          {results.isFetchNextPageError ? (
            <ErrorState title="More titles didn’t load" onRetry={() => void fetchNextPage()} />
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
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="aspect-[2/3]" />
        ))}
      </div>
    </div>
  )
}

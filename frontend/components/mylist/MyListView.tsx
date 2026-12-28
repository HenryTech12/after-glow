'use client'

import Link from 'next/link'
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import type { Page, TitleSummary } from '@/lib/api/types'
import { useWatchlist } from '@/lib/store/watchlist'

type Sort = 'added' | 'title' | 'rating' | 'year'
type Kind = 'all' | 'movie' | 'series'

const SORTS: { value: Sort; label: string }[] = [
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'A to Z' },
  { value: 'rating', label: 'Highest rated' },
  { value: 'year', label: 'Newest release' },
]

const subscribeHydration = (cb: () => void) => useWatchlist.persist.onFinishHydration(cb)
const getHydrated = () => useWatchlist.persist.hasHydrated()
const getServerHydrated = () => false

export function sortList(
  items: TitleSummary[],
  addedAt: Map<string, string>,
  sort: Sort,
  kind: Kind,
): TitleSummary[] {
  const filtered = kind === 'all' ? items : items.filter((t) => t.kind === kind)
  return [...filtered].sort((a, b) => {
    switch (sort) {
      case 'title':
        return a.title.localeCompare(b.title)
      case 'rating':
        return b.rating - a.rating
      case 'year':
        return b.year - a.year
      default:
        return (addedAt.get(b.id) ?? '').localeCompare(addedAt.get(a.id) ?? '')
    }
  })
}

type Loaded =
  { key: string; status: 'success'; data: Page<TitleSummary> } | { key: string; status: 'error' }

/**
 * The saved titles, fetched with plain fetch: the list's ids live on this device, sorting is
 * local, and a retry is the only refetch, so My list needs no TanStack Query (D-057).
 */
function useTitles(ids: string[] | null) {
  const key = ids && ids.length > 0 ? ids.join(',') : null
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<(Loaded & { attempt: number }) | null>(null)
  useEffect(() => {
    if (!key) return
    const ac = new AbortController()
    api.titles({ ids: key.split(','), limit: 50 }, ac.signal).then(
      (data) => setLoaded({ key, attempt, status: 'success', data }),
      () => {
        if (!ac.signal.aborted) setLoaded({ key, attempt, status: 'error' })
      },
    )
    return () => ac.abort()
  }, [key, attempt])
  const current = loaded && loaded.key === key && loaded.attempt === attempt ? loaded : null
  return {
    data: current?.status === 'success' ? current.data : undefined,
    isPending: key !== null && !current,
    isError: current?.status === 'error',
    refetch: () => setAttempt((n) => n + 1),
  }
}

export function MyListView() {
  const entries = useWatchlist((s) => s.items)
  const hydrated = useSyncExternalStore(subscribeHydration, getHydrated, getServerHydrated)
  const [sort, setSort] = useState<Sort>('added')
  const [kind, setKind] = useState<Kind>('all')
  const sortId = useId()
  const ids = entries.map((e) => e.id)

  const titles = useTitles(hydrated ? ids : null)

  const addedAt = useMemo(() => new Map(entries.map((e) => [e.id, e.added_at])), [entries])
  const items = useMemo(
    () => sortList(titles.data?.items ?? [], addedAt, sort, kind),
    [titles.data, addedAt, sort, kind],
  )

  return (
    <div className="page-gutter flex flex-col gap-5 pt-(--nav-height) pb-12">
      <header className="flex flex-col gap-1 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">My list</h1>
        <p className="when-signed-out text-muted text-sm">
          Saved on this device.{' '}
          <Link
            href="/signup?next=%2Fmylist"
            className="text-text font-semibold underline-offset-4 hover:underline"
          >
            Create a free account
          </Link>{' '}
          to keep it on every device.
        </p>
        <p className="when-signed-in text-muted text-sm">
          Saved to your profile.{' '}
          <Link
            href="/requests"
            className="text-text font-semibold underline-offset-4 hover:underline"
          >
            Films you requested
          </Link>
        </p>
      </header>

      {!hydrated ? (
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="aspect-[2/3]" />
          ))}
        </div>
      ) : ids.length === 0 ? (
        <EmptyState
          title="Your list is empty"
          description="Tap + on any title to save it here for later."
          action={
            <Link
              href="/discover"
              className="bg-accent text-text inline-flex min-h-11 items-center rounded-full px-6 font-semibold"
            >
              Find something to watch
            </Link>
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Type" className="flex gap-2">
              {(
                [
                  ['all', 'All'],
                  ['movie', 'Movies'],
                  ['series', 'Series'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => setKind(value)}
                  className="aria-pressed:bg-text aria-pressed:text-bg border-border text-text min-h-11 rounded-full border px-5 text-sm font-medium"
                >
                  {label}
                </button>
              ))}
            </div>
            <label htmlFor={sortId} className="sr-only">
              Sort my list
            </label>
            <select
              id={sortId}
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              className="border-border bg-surface-2 text-text min-h-11 rounded-full border px-4 text-sm"
            >
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <p className="text-muted ml-auto text-sm" role="status">
              {items.length} of {ids.length} saved
            </p>
          </div>
          {titles.isPending ? (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-busy="true">
              {ids.slice(0, 12).map((id) => (
                <Skeleton key={id} className="aspect-[2/3]" />
              ))}
            </div>
          ) : titles.isError ? (
            <ErrorState title="Your list didn’t load" onRetry={() => void titles.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              title={`No ${kind === 'movie' ? 'movies' : 'series'} in your list`}
              action={
                <button
                  type="button"
                  onClick={() => setKind('all')}
                  className="border-border text-text min-h-11 rounded-full border px-6"
                >
                  Show everything
                </button>
              }
            />
          ) : (
            <ul
              data-testid="mylist-grid"
              className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6"
            >
              {items.map((t) => (
                <li key={t.id}>
                  <TitleCard
                    title={t}
                    context="mylist"
                    sizes="(min-width: 1024px) 16vw, (min-width: 640px) 25vw, 33vw"
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

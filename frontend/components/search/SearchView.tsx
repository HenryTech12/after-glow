'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { Icon } from '@/components/ui/Icon'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import { qk } from '@/lib/api/keys'
import type { PopularSearches, SearchHit, SearchResults } from '@/lib/api/types'
import { metaLine } from '@/lib/catalogue'
import { useDebounced } from '@/lib/hooks/useDebounced'
import { useOpenTitle } from '@/lib/hooks/useOpenTitle'
import { type QueryState, useLiveModule } from '@/lib/live-state'
import { useRecentSearches } from '@/lib/store/recentSearches'

const SUGGESTION_LIMIT = 6

function hitLabel(hit: SearchHit): string {
  switch (hit.type) {
    case 'title':
      return hit.title.title
    case 'person':
      return hit.person.name
    case 'genre':
      return hit.genre.name
    case 'mood':
      return hit.mood.name
  }
}

function hitDetail(hit: SearchHit): string {
  switch (hit.type) {
    case 'title':
      return metaLine(hit.title)
    case 'person':
      return `Person · ${hit.known_for.slice(0, 2).join(', ')}`
    case 'genre':
      return 'Genre'
    case 'mood':
      return 'Mood'
  }
}

function hitHref(hit: SearchHit): string {
  switch (hit.type) {
    case 'title':
      return `/title/${hit.title.slug}`
    case 'person':
      return `/search?q=${encodeURIComponent(hit.person.name)}`
    case 'genre':
      return `/discover?genre=${hit.genre.slug}`
    case 'mood':
      return `/discover?mood=${hit.mood.slug}`
  }
}

function hitKey(hit: SearchHit): string {
  return `${hit.type}-${hitLabel(hit)}`
}

/** What the server answered for the URL, so the first view needs no client fetch. */
export interface SearchFirst {
  query: string
  results: SearchResults | null
  popular: PopularSearches | null
}

export function SearchView({ initial }: { initial?: SearchFirst }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const openTitle = useOpenTitle()
  const urlQuery = params.get('q') ?? ''
  const [text, setText] = useState(urlQuery)
  const [listOpen, setListOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const recent = useRecentSearches()

  useEffect(() => {
    void useRecentSearches.persist.rehydrate()
    inputRef.current?.focus()
  }, [])

  // Keep the box in step when the URL changes (Back/Forward, a link to a person).
  const [syncedQuery, setSyncedQuery] = useState(urlQuery)
  if (urlQuery !== syncedQuery) {
    setSyncedQuery(urlQuery)
    setText(urlQuery)
  }

  const debounced = useDebounced(text.trim(), 150)

  // Instant results: the URL follows what is typed, so results are shareable and Back works.
  // Only while Search is the page: a result opens the title modal over it, and writing the query
  // then would put `?q=` on the title's URL.
  useEffect(() => {
    if (pathname !== '/search' || debounced === urlQuery.trim()) return
    const qs = debounced ? `?q=${encodeURIComponent(debounced)}` : ''
    router.replace(`${pathname}${qs}`, { scroll: false })
    // urlQuery is read, not tracked: tracking it would undo typing during navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, pathname, router])

  // The server answered the URL's query and the popular list. TanStack Query loads only once
  // the page needs the client: a new query, a retry, or data the server could not get (D-057).
  const serverResults =
    initial?.results && initial.query === debounced ? initial.results : undefined
  const needPopular = !initial?.popular
  const [retryResults, setRetryResults] = useState(0)
  const [retryPopular, setRetryPopular] = useState(0)
  const [engaged, setEngaged] = useState(false)
  const needed =
    (debounced.length > 0 && !serverResults) || needPopular || retryResults + retryPopular > 0
  if (needed && !engaged) setEngaged(true)
  const live = useLiveModule(engaged)
  const [resultState, setResultState] = useState<QueryState<SearchResults> | null>(null)
  const [popularState, setPopularState] = useState<QueryState<PopularSearches> | null>(null)
  const onResults = useCallback((s: QueryState<SearchResults>) => setResultState(s), [])
  const onPopular = useCallback((s: QueryState<PopularSearches>) => setPopularState(s), [])
  const searchFn = useCallback(
    (signal: AbortSignal) => api.search(debounced, 40, signal),
    [debounced],
  )

  const liveResults = resultState?.key === debounced ? resultState : null
  const results = {
    // While a new query loads, the last results stay up (`settled` says they are not yet its).
    data: debounced
      ? (liveResults?.data ?? serverResults ?? resultState?.data ?? initial?.results ?? undefined)
      : undefined,
    isError: liveResults
      ? liveResults.status === 'error'
      : debounced.length > 0 && !serverResults && live.failed,
    refetch: () => {
      if (live.failed) live.retry()
      setRetryResults((n) => n + 1)
    },
  }
  const popularData = popularState?.data ?? initial?.popular ?? undefined
  const popularError = popularState ? popularState.status === 'error' : needPopular && live.failed
  const popular = {
    data: popularData,
    isError: !popularData && popularError,
    isPending: !popularData && !popularError,
    refetch: () => {
      if (live.failed) live.retry()
      setRetryPopular((n) => n + 1)
    },
  }

  const suggestions = debounced ? (results.data?.items.slice(0, SUGGESTION_LIMIT) ?? []) : []
  const showList = listOpen && suggestions.length > 0

  const commit = (q: string) => {
    const trimmed = q.trim()
    if (trimmed) recent.add(trimmed)
    setText(trimmed)
    setListOpen(false)
    router.replace(trimmed ? `${pathname}?q=${encodeURIComponent(trimmed)}` : pathname, {
      scroll: false,
    })
  }

  const chooseHit = (hit: SearchHit) => {
    recent.add(hitLabel(hit))
    setListOpen(false)
    if (hit.type === 'title') openTitle(hit.title.slug)
    else router.push(hitHref(hit))
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const hit = active >= 0 ? suggestions[active] : undefined
    if (hit) chooseHit(hit)
    else commit(text)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault()
      setListOpen(true)
      setActive((i) => (i + 1) % suggestions.length)
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault()
      setListOpen(true)
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1))
    } else if (e.key === 'Escape') {
      if (showList) {
        e.preventDefault()
        setListOpen(false)
        setActive(-1)
      }
    }
  }

  const hits = debounced ? (results.data?.items ?? []) : []
  const titleHits = hits.filter(
    (h): h is Extract<SearchHit, { type: 'title' }> => h.type === 'title',
  )
  const otherHits = hits.filter((h) => h.type !== 'title')
  const settled = results.data?.query === debounced

  return (
    <div className="page-gutter mx-auto flex max-w-6xl flex-col gap-6 pt-(--nav-height) pb-12">
      {live.mod ? (
        <>
          <live.mod.LiveQuery
            queryKey={qk.search(debounced)}
            stateKey={debounced}
            queryFn={searchFn}
            enabled={debounced.length > 0}
            initialData={serverResults}
            keepPrevious
            retry={retryResults}
            onState={onResults}
          />
          <live.mod.LiveQuery
            queryKey={qk.popularSearches}
            stateKey="popular"
            queryFn={api.popularSearches}
            enabled={needPopular || retryPopular > 0}
            initialData={initial?.popular ?? undefined}
            retry={retryPopular}
            onState={onPopular}
          />
        </>
      ) : null}
      <h1 className="sr-only">Search</h1>
      <form role="search" onSubmit={onSubmit} className="relative pt-6">
        <label htmlFor="search-input" className="sr-only">
          Search titles, people, genres and moods
        </label>
        <div className="bg-surface-2 border-border focus-within:border-text-2 flex items-center gap-3 rounded-full border px-5">
          <Icon name="search" className="text-muted size-5 shrink-0" />
          <input
            ref={inputRef}
            id="search-input"
            type="search"
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Titles, people, genres, moods"
            value={text}
            maxLength={100}
            onChange={(e) => {
              setText(e.target.value)
              setListOpen(true)
              setActive(-1)
            }}
            onKeyDown={onKeyDown}
            onFocus={() => setListOpen(true)}
            onBlur={() => setListOpen(false)}
            className="text-text placeholder:text-muted min-h-14 w-full bg-transparent text-lg outline-none"
          />
          {text ? (
            <button
              type="button"
              onClick={() => {
                setText('')
                commit('')
                inputRef.current?.focus()
              }}
              className="text-muted hover:text-text inline-flex size-11 shrink-0 items-center justify-center rounded-full"
            >
              <Icon name="close" className="size-5" />
              <span className="sr-only">Clear search</span>
            </button>
          ) : null}
        </div>
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          hidden={!showList}
          className="bg-surface border-border absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-[var(--radius-lg)] border shadow-(--shadow-raised)"
        >
          {suggestions.map((hit, i) => (
            <li
              key={hitKey(hit)}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown (not click) so the choice lands before the input's blur closes the list.
              onMouseDown={(e) => {
                e.preventDefault()
                chooseHit(hit)
              }}
              className="aria-selected:bg-surface-2 hover:bg-surface-2 flex min-h-12 cursor-pointer flex-col justify-center px-5 py-2"
            >
              <span className="text-text">{hitLabel(hit)}</span>
              <span className="text-muted text-xs">{hitDetail(hit)}</span>
            </li>
          ))}
        </ul>
      </form>

      <p role="status" aria-live="polite" className="sr-only">
        {debounced && settled ? `${hits.length} results for ${debounced}` : ''}
      </p>

      {!debounced ? (
        <div className="grid gap-8 md:grid-cols-2">
          {recent.items.length > 0 ? (
            <section aria-labelledby="recent-heading" className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 id="recent-heading" className="text-text font-semibold">
                  Recent searches
                </h2>
                <button
                  type="button"
                  onClick={recent.clear}
                  className="text-muted hover:text-text min-h-11 px-2 text-sm"
                >
                  Clear all
                </button>
              </div>
              <ul className="flex flex-col">
                {recent.items.map((q) => (
                  <li key={q} className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => commit(q)}
                      className="text-text-2 hover:text-text flex min-h-11 flex-1 items-center gap-3 text-left"
                    >
                      <Icon name="clock" className="text-muted size-4" />
                      {q}
                    </button>
                    <button
                      type="button"
                      onClick={() => recent.remove(q)}
                      className="text-muted hover:text-text inline-flex size-11 items-center justify-center"
                    >
                      <Icon name="close" className="size-4" />
                      <span className="sr-only">Remove {q} from recent searches</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="popular-heading" className="flex flex-col gap-3">
            <h2 id="popular-heading" className="text-text font-semibold">
              Popular searches
            </h2>
            {popular.isPending ? (
              <Skeleton className="h-24" />
            ) : popular.isError ? (
              <ErrorState
                title="Popular searches didn’t load"
                onRetry={() => void popular.refetch()}
              />
            ) : popular.data ? (
              <ul className="flex flex-wrap gap-2">
                {popular.data.items.map(({ query }) => (
                  <li key={query}>
                    <button
                      type="button"
                      onClick={() => commit(query)}
                      className="border-border text-text-2 hover:text-text min-h-11 rounded-full border px-4 text-sm"
                    >
                      {query}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      ) : results.isError ? (
        <ErrorState title="Search didn’t load" onRetry={() => void results.refetch()} />
      ) : !results.data ? (
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="aspect-[2/3]" />
          ))}
        </div>
      ) : hits.length === 0 && settled ? (
        <EmptyState
          title={`No matches for “${debounced}”`}
          description="Can’t remember the name? Describe the film you remember and Glow will look for it. Not on Afterglow yet? Ask for it."
          action={
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href={`/glow?q=${encodeURIComponent(debounced)}`}
                className="bg-gold text-bg inline-flex min-h-11 items-center rounded-full px-6 font-semibold"
              >
                Ask Glow
              </Link>
              <Link
                href={`/requests?q=${encodeURIComponent(debounced)}`}
                className="border-border inline-flex min-h-11 items-center rounded-full border px-6 font-semibold hover:bg-white/10"
              >
                Request this film
              </Link>
            </div>
          }
        />
      ) : (
        <div className="flex flex-col gap-6">
          {results.data.close_matches ? (
            <p className="text-muted text-sm">
              No exact match for “{debounced}”. Including close matches.
            </p>
          ) : null}
          {otherHits.length > 0 ? (
            <ul aria-label="People, genres and moods" className="flex flex-wrap gap-2">
              {otherHits.map((hit) => (
                <li key={hitKey(hit)}>
                  <Link
                    href={hitHref(hit)}
                    onClick={() => recent.add(hitLabel(hit))}
                    className="border-border hover:border-text-2 flex min-h-11 flex-col justify-center rounded-[var(--radius-md)] border px-4 py-1"
                  >
                    <span className="text-text text-sm">{hitLabel(hit)}</span>
                    <span className="text-muted text-xs">{hitDetail(hit)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {titleHits.length > 0 ? (
            <section aria-labelledby="title-results">
              <h2 id="title-results" className="text-text mb-3 font-semibold">
                Titles
              </h2>
              <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {titleHits.map((hit) => (
                  <li key={hit.title.id}>
                    <TitleCard
                      title={hit.title}
                      context="search"
                      sizes="(min-width: 1024px) 16vw, (min-width: 640px) 25vw, 33vw"
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  )
}

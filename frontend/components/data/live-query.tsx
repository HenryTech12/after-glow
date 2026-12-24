'use client'

// TanStack Query for views whose first data comes from the server (D-057). A view renders from
// its server data with plain React and mounts one of these, lazily, only once it needs the
// client: the next page of an infinite list, a retry, or a query the server did not answer.
// They render nothing; they run the query and report its state to the view, so the view's
// markup stays where it is when this module arrives.

import {
  type InfiniteData,
  QueryClientProvider,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { getQueryClient } from '@/lib/api/query'
import type { Page } from '@/lib/api/types'
import type { InfiniteState, QueryState } from '@/lib/live-state'

export interface LiveInfiniteProps<T> {
  queryKey: readonly unknown[]
  /** Identifies the request in the reported state. */
  stateKey: string
  queryFn: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>
  /** The server's first page for this request, when it has one. */
  firstPage?: Page<T>
  /** Raised by one to ask for the next page. */
  more: number
  /** Raised by one to retry a failed first page. */
  retry: number
  onState: (state: InfiniteState<T>) => void
}

function Infinite<T>({
  queryKey,
  stateKey,
  queryFn,
  firstPage,
  more,
  retry,
  onState,
}: LiveInfiniteProps<T>) {
  const q = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => queryFn(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page<T>) => last.next_cursor ?? undefined,
    initialData: firstPage
      ? ({ pages: [firstPage], pageParams: [undefined] } as InfiniteData<
          Page<T>,
          string | undefined
        >)
      : undefined,
  })
  const { hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = q

  const askedMore = useRef(0)
  const items = q.data?.pages.flatMap((p) => p.items)
  // Reported before the effect below asks for a page, so a request not yet started shows as
  // loading.
  useEffect(() => {
    onState({
      key: stateKey,
      status: q.status,
      items: items ?? [],
      hasNextPage,
      isFetchingNextPage: isFetchingNextPage || (more > askedMore.current && hasNextPage),
      isFetchNextPageError: q.isFetchNextPageError,
    })
    // `items` is derived from q.data; reporting follows the query's own changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    stateKey,
    q.status,
    q.data,
    hasNextPage,
    isFetchingNextPage,
    q.isFetchNextPageError,
    more,
    onState,
  ])
  // Each new request for more fetches the next page, once one is not already on its way.
  useEffect(() => {
    if (more <= askedMore.current || !hasNextPage || isFetchingNextPage) return
    askedMore.current = more
    void fetchNextPage()
  }, [more, hasNextPage, isFetchingNextPage, fetchNextPage])

  const askedRetry = useRef(retry)
  useEffect(() => {
    if (retry <= askedRetry.current) return
    askedRetry.current = retry
    void refetch()
  }, [retry, refetch])

  return null
}

export function LiveInfinite<T>(props: LiveInfiniteProps<T>) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <Infinite {...props} />
    </QueryClientProvider>
  )
}

export interface LiveQueryProps<T> {
  queryKey: readonly unknown[]
  stateKey: string
  queryFn: (signal: AbortSignal) => Promise<T>
  enabled: boolean
  /** The server's data for this key, when it has it. */
  initialData?: T
  /** Keep showing the last data while a new key loads (typing in search). */
  keepPrevious?: boolean
  retry: number
  onState: (state: QueryState<T>) => void
}

function Single<T>({
  queryKey,
  stateKey,
  queryFn,
  enabled,
  initialData,
  keepPrevious = false,
  retry,
  onState,
}: LiveQueryProps<T>) {
  const q = useQuery({
    queryKey,
    queryFn: ({ signal }) => queryFn(signal),
    enabled,
    initialData,
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  })
  const { refetch } = q
  const asked = useRef(retry)
  useEffect(() => {
    if (retry <= asked.current) return
    asked.current = retry
    void refetch()
  }, [retry, refetch])
  useEffect(() => {
    onState({ key: stateKey, status: q.status, data: q.data })
  }, [stateKey, q.status, q.data, onState])
  return null
}

export function LiveQuery<T>(props: LiveQueryProps<T>) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <Single {...props} />
    </QueryClientProvider>
  )
}

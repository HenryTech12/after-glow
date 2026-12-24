// State that components/data/live-query reports to a view, and how a view loads that module
// (D-057). No TanStack Query here, so first-load code can import it.

import { useEffect, useState } from 'react'

export type LiveStatus = 'pending' | 'error' | 'success'

export interface InfiniteState<T> {
  /** The request this state answers (the view's own key for it). */
  key: string
  status: LiveStatus
  items: T[]
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
}

export interface QueryState<T> {
  key: string
  status: LiveStatus
  data: T | undefined
}

let mod: Promise<typeof import('@/components/data/live-query')> | null = null

/** The live-query module, fetched once; a failed fetch is retried on the next need. */
export function loadLiveQuery() {
  mod ??= import('@/components/data/live-query').catch((error: unknown) => {
    mod = null
    throw error
  })
  return mod
}

type LiveModule = typeof import('@/components/data/live-query')

/**
 * The live-query module once `needed` turns true (and stays loaded after). `failed` is set when
 * the fetch fails, offline for instance; `retry` tries again.
 */
export function useLiveModule(needed: boolean) {
  const [loaded, setLoaded] = useState<LiveModule | null>(null)
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!needed || loaded) return
    let live = true
    loadLiveQuery().then(
      (m) => live && setLoaded(m),
      () => live && setFailedAt(attempt),
    )
    return () => {
      live = false
    }
  }, [needed, loaded, attempt])
  return {
    mod: loaded,
    failed: failedAt !== null && failedAt === attempt && !loaded,
    retry: () => setAttempt((n) => n + 1),
  }
}

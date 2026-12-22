import { QueryClient } from '@tanstack/react-query'

import { isRetryable } from './client'
import type { TitleQuery } from './types'

/** Query keys in one place, so invalidation stays explicit. */
export const qk = {
  home: ['home'] as const,
  facets: ['facets'] as const,
  titles: (q: TitleQuery & { ids?: readonly string[] }) => ['titles', q] as const,
  title: (id: string) => ['title', id] as const,
  similar: (id: string) => ['title', id, 'similar'] as const,
  reviews: (id: string) => ['title', id, 'reviews'] as const,
  search: (q: string) => ['search', q] as const,
  popularSearches: ['search', 'popular'] as const,
  person: (slug: string) => ['person', slug] as const,
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 10 * 60_000,
        // Two retries with backoff for network errors, timeouts, 5xx and 429; never for 4xx.
        retry: (count, err) => count < 2 && isRetryable(err),
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
        refetchOnWindowFocus: false,
      },
    },
  })
}

let browserClient: QueryClient | undefined

/**
 * The QueryClient for this render. In the browser, one client for the whole session; on the
 * server, a fresh one per call so no data is shared between requests.
 */
export function getQueryClient(): QueryClient {
  if (typeof window === 'undefined') return makeQueryClient()
  browserClient ??= makeQueryClient()
  return browserClient
}

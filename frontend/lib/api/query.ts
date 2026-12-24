import { QueryClient } from '@tanstack/react-query'

import { isRetryable } from './client'

export { qk } from './keys'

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

'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { getQueryClient } from '@/lib/api/query'

/**
 * Server-state provider for the views that fetch on the client (browse, search, My list,
 * title detail). It wraps those views rather than the whole app, so routes that do not fetch
 * on the client, Home first, do not load TanStack Query (D-007). Every instance in the
 * browser shares one QueryClient, so the cache survives navigation between them.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={getQueryClient()}>{children}</QueryClientProvider>
}

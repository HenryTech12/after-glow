'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { getQueryClient } from '@/lib/api/query'

/**
 * Server-state provider for the title detail views. It wraps those views rather than the whole
 * app, so routes that do not need it do not load TanStack Query (D-007). Browse and search
 * load it on demand through components/data/live-query, and My list does without it (D-057).
 * Every instance in the browser shares one QueryClient, so the cache survives navigation.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={getQueryClient()}>{children}</QueryClientProvider>
}

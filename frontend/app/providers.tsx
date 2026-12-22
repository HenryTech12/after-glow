'use client'

import { LazyMotion, MotionConfig } from 'framer-motion'
import { QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'

import { makeQueryClient } from '@/lib/api/query'
import { rehydrateWatchlist } from '@/lib/store/watchlist'

const loadMotionFeatures = () => import('@/lib/motion-features').then((mod) => mod.default)

/**
 * Client-wide providers.
 * - MotionConfig honours the OS reduced-motion setting for every animation.
 * - LazyMotion (strict) keeps animation features out of the first-route bundle.
 * - One QueryClient per browser session holds server state (TanStack Query).
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(makeQueryClient)
  useEffect(() => {
    // Device-local stores hydrate after mount so server and first client render match.
    void rehydrateWatchlist()
  }, [])
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <LazyMotion features={loadMotionFeatures} strict>
          {children}
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  )
}

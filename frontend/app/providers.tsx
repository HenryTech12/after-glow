'use client'

import { LazyMotion, MotionConfig } from 'framer-motion'
import { type ReactNode, useEffect } from 'react'

import { rehydrateWatchlist } from '@/lib/store/watchlist'

const loadMotionFeatures = () => import('@/lib/motion-features').then((mod) => mod.default)

/**
 * Client-wide providers.
 * - MotionConfig honours the OS reduced-motion setting for every animation.
 * - LazyMotion (strict) keeps animation features out of the first-route bundle.
 * Server state (TanStack Query) is provided only by the views that fetch on the client,
 * through components/providers/QueryProvider, so Home does not load it.
 */
export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    // Device-local stores hydrate after mount so server and first client render match.
    void rehydrateWatchlist()
  }, [])
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadMotionFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  )
}

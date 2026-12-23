'use client'

import { type ReactNode, useEffect } from 'react'

import { rehydrateWatchlist } from '@/lib/store/watchlist'

/**
 * Client-wide providers. Deliberately thin, because everything here loads on every route:
 * - Motion context lives in components/motion/MotionRoot, around the islands that animate
 *   (D-035), so Home's first paint does not load Framer Motion.
 * - Server state (TanStack Query) lives in components/providers/QueryProvider, around the
 *   views that fetch on the client.
 */
export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    // Device-local stores hydrate after mount so server and first client render match.
    void rehydrateWatchlist()
  }, [])
  return children
}

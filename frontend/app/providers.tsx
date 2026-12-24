'use client'

import { type ReactNode, useEffect } from 'react'

import { rehydrateWatchlist } from '@/lib/store/watchlist'

/**
 * Client-wide providers. Deliberately thin, because everything here loads on every route:
 * - Motion context lives in components/motion/MotionRoot, around the islands that animate
 *   (D-035), so Home's first paint does not load Framer Motion.
 * - Server state (TanStack Query) lives in components/providers/QueryProvider around the title
 *   views, and loads on demand in browse and search (components/data/live-query, D-057).
 */
export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    // Device-local stores hydrate after mount so server and first client render match.
    void rehydrateWatchlist()
    // Signed in (pre-paint hint, lib/session-hint): resume syncing the device library.
    if (document.documentElement.hasAttribute('data-signed')) {
      void import('@/lib/account-sync').then((m) => m.resumeSync()).catch(() => undefined)
    }
  }, [])
  return children
}

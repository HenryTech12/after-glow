'use client'

import { useSyncExternalStore } from 'react'

/**
 * True once the page has scrolled past `threshold` pixels.
 * Scroll events are coalesced to one read per animation frame.
 */
export function useScrolled(threshold = 8): boolean {
  return useSyncExternalStore(
    (notify) => {
      let frame = 0
      const onScroll = () => {
        if (frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          notify()
        })
      }
      window.addEventListener('scroll', onScroll, { passive: true })
      return () => {
        window.removeEventListener('scroll', onScroll)
        if (frame) cancelAnimationFrame(frame)
      }
    },
    () => window.scrollY > threshold,
    () => false,
  )
}

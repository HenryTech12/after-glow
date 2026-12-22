'use client'

import { useEffect, useState } from 'react'

/**
 * False until the page has loaded and the main thread has gone idle, then true for good.
 * Decorative extras (particles, rising reactions) wait for this so they never compete with
 * hydration and first input on a low-end phone (TBT, D-031). `timeout` caps the wait on a
 * browser that never reports idle; without requestIdleCallback a plain timer stands in.
 */
export function useAfterIdle(timeout = 2500): boolean {
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    let cancelled = false
    let idleId: number | undefined
    let timer: number | undefined
    const done = () => {
      if (!cancelled) setIdle(true)
    }
    const schedule = () => {
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(done, { timeout })
      } else {
        timer = window.setTimeout(done, 200)
      }
    }
    if (document.readyState === 'complete') schedule()
    else window.addEventListener('load', schedule, { once: true })
    return () => {
      cancelled = true
      window.removeEventListener('load', schedule)
      if (idleId !== undefined) window.cancelIdleCallback(idleId)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [timeout])
  return idle
}

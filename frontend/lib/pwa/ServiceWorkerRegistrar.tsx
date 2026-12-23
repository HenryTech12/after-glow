'use client'

import { useEffect } from 'react'

import { afterLoad } from '@/lib/afterLoad'

/** How long after `load` the service worker waits before registering (D-049). */
export const SW_REGISTER_DELAY_MS = 3000

/**
 * Registers the service worker in production builds only (it would cache dev assets). It waits
 * until a few seconds after `load`, then for an idle moment: installing and claiming the page
 * would otherwise compete with the hero becoming interactive in the first second (D-049).
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return
    let cancelled = false
    let timer = 0
    let idle = 0
    const register = () => {
      if (cancelled) return
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error: unknown) => {
        console.error('Service worker registration failed', error)
      })
    }
    void afterLoad().then(() => {
      if (cancelled) return
      timer = window.setTimeout(() => {
        if ('requestIdleCallback' in window)
          idle = window.requestIdleCallback(register, { timeout: 5000 })
        else register()
      }, SW_REGISTER_DELAY_MS)
    })
    return () => {
      cancelled = true
      clearTimeout(timer)
      if (idle) window.cancelIdleCallback(idle)
    }
  }, [])
  return null
}

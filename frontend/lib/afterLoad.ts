/**
 * Resolves once the page's `load` event has fired (at once if it already has, or on the
 * server). Code that only makes first paint interactive, such as the hero's tilt and
 * parallax, waits for this so it never competes with the HTML, CSS and LCP image (D-035).
 */
export function afterLoad(): Promise<void> {
  if (typeof window === 'undefined' || document.readyState === 'complete') return Promise.resolve()
  return new Promise((resolve) => window.addEventListener('load', () => resolve(), { once: true }))
}

/**
 * Resolves after `load` and then the first idle moment (or `timeout` ms at most), for work that
 * should never share the load-time main thread with hydration (D-060).
 */
export function afterLoadIdle(timeout = 2000): Promise<void> {
  return afterLoad().then(
    () =>
      new Promise<void>((resolve) => {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(() => resolve(), { timeout })
        } else {
          window.setTimeout(resolve, 200)
        }
      }),
  )
}

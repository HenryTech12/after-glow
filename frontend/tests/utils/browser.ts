// Controllable stand-ins for browser APIs that jsdom does not implement.

const media = new Map<string, boolean>()
const mediaListeners = new Set<() => void>()

/** Set whether a media query matches, e.g. setMedia('(prefers-reduced-motion: reduce)', true). */
export function setMedia(query: string, matches: boolean) {
  media.set(query, matches)
  mediaListeners.forEach((l) => l())
}

let intersecting = true
/** Whether observed elements report as on screen. */
export function setIntersecting(value: boolean) {
  intersecting = value
}

export function installBrowserMocks() {
  media.clear()
  // Libraries that cached a media query (framer's reduced-motion flag) re-read it now.
  mediaListeners.forEach((l) => l())
  intersecting = true
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return media.get(query) ?? false
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, l: () => void) => mediaListeners.add(l),
      removeEventListener: (_: string, l: () => void) => mediaListeners.delete(l),
      addListener: (l: () => void) => mediaListeners.add(l),
      removeListener: (l: () => void) => mediaListeners.delete(l),
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList

  class MockIntersectionObserver {
    constructor(private cb: IntersectionObserverCallback) {}
    observe(el: Element) {
      this.cb(
        [{ isIntersecting: intersecting, target: el } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  window.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver
  globalThis.IntersectionObserver = window.IntersectionObserver
}

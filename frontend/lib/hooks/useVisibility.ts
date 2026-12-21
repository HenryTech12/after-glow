'use client'

import { type RefObject, useEffect, useState, useSyncExternalStore } from 'react'

function subscribeVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}

/** False while the tab is hidden, so animations and render loops can pause. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState !== 'hidden',
    () => true,
  )
}

/** True while the element is at least partly on screen. */
export function useInView<T extends Element>(ref: RefObject<T | null>, rootMargin = '0px') {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    // Without IntersectionObserver, stay "not in view": looping motion simply does not start.
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? false), {
      rootMargin,
    })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, rootMargin])
  return inView
}

/** On screen and the tab is visible: the condition for running any looping animation. */
export function useActive<T extends Element>(ref: RefObject<T | null>) {
  const inView = useInView(ref)
  const visible = usePageVisible()
  return inView && visible
}

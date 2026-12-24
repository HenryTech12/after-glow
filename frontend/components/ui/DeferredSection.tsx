'use client'

import {
  type ReactNode,
  startTransition,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

const noopSubscribe = () => () => {}

// Every waiting section. When one loads, those above it in the document load too: a jump to the
// end (End key, an in-page link, a restored scroll, inside a scrolling modal as on the page)
// passes them without ever making them intersect.
const waiting = new Map<HTMLElement, () => void>()

function revealUpTo(el: HTMLElement) {
  for (const [other, reveal] of waiting) {
    if (other === el || other.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) {
      reveal()
    }
  }
}

/**
 * Renders `placeholder` until the section comes within `ahead` of the viewport, or has been
 * scrolled past, then renders `children` (and keeps them). Counting "scrolled past" matters for
 * jumps (End key, an in-page link, a restored scroll position): the section never crosses the
 * viewport then, and would otherwise stay a placeholder above the reader (D-060). Used to keep below-the-fold code, such as the Top 10
 * coverflow, out of the first paint. The placeholder must reserve the final height (no CLS).
 * Without IntersectionObserver the children render straight away.
 */
export function DeferredSection({
  children,
  placeholder,
  ahead = 200,
}: {
  children: ReactNode
  placeholder: ReactNode
  /** How far below the viewport, in px, a section starts loading. */
  ahead?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const unsupported = useSyncExternalStore(
    noopSubscribe,
    () => typeof IntersectionObserver === 'undefined',
    () => false,
  )

  useEffect(() => {
    const el = ref.current
    if (!el || near || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        // A transition renders the section in small time slices, so revealing a row of
        // interactive cards never blocks input (TBT, D-031).
        if (entries.some((e) => e.isIntersecting)) revealUpTo(el)
      },
      // The root reaches far above the viewport, so a section above it counts as intersecting.
      { rootMargin: `100000px 0px ${ahead}px 0px` },
    )
    waiting.set(el, () => startTransition(() => setNear(true)))
    io.observe(el)
    return () => {
      waiting.delete(el)
      io.disconnect()
    }
  }, [near, ahead])

  return <div ref={ref}>{near || unsupported ? children : placeholder}</div>
}

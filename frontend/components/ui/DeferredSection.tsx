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

/**
 * Renders `placeholder` until the section comes within `rootMargin` of the viewport, then
 * renders `children` (and keeps them). Used to keep below-the-fold code, such as the Top 10
 * coverflow, out of the first paint. The placeholder must reserve the final height (no CLS).
 * Without IntersectionObserver the children render straight away.
 */
export function DeferredSection({
  children,
  placeholder,
  rootMargin = '200px 0px',
}: {
  children: ReactNode
  placeholder: ReactNode
  rootMargin?: string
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
        if (entries.some((e) => e.isIntersecting)) startTransition(() => setNear(true))
      },
      { rootMargin },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near, rootMargin])

  return <div ref={ref}>{near || unsupported ? children : placeholder}</div>
}

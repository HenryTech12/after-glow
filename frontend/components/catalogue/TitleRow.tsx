'use client'

import Link from 'next/link'
import { Children, type ReactNode, useRef } from 'react'

import { Icon } from '@/components/ui/Icon'

export interface TitleRowProps {
  id: string
  title: string
  /** Optional "See all" destination. */
  href?: string
  children: ReactNode
  /** Card width utility, e.g. "w-36 sm:w-44" for posters or "w-64 sm:w-80" for 16:9. */
  itemClassName?: string
}

/**
 * A horizontally scrolling row with native touch scrolling and scroll-snap. Desktop gets
 * previous/next buttons; keyboard users tab through the cards, which scroll into view.
 */
export function TitleRow({
  id,
  title,
  href,
  children,
  itemClassName = 'w-36 sm:w-44',
}: TitleRowProps) {
  const scroller = useRef<HTMLUListElement>(null)
  const headingId = `${id}-heading`

  const page = (dir: 1 | -1) => {
    const el = scroller.current
    if (!el) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: reduced ? 'auto' : 'smooth' })
  }

  return (
    <section aria-labelledby={headingId} className="relative py-3">
      <div className="page-gutter mb-2 flex items-end justify-between gap-4">
        <h2 id={headingId} className="font-display text-text text-lg font-semibold md:text-xl">
          {title}
        </h2>
        <div className="flex items-center gap-1">
          {href ? (
            <Link
              href={href}
              className="text-muted hover:text-text focus-visible:text-text rounded-full px-3 py-2 text-sm"
            >
              See all
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => page(-1)}
            aria-label={`Scroll ${title} back`}
            className="text-muted hover:text-text hidden size-11 items-center justify-center rounded-full md:flex"
          >
            <Icon name="chevron-left" />
          </button>
          <button
            type="button"
            onClick={() => page(1)}
            aria-label={`Scroll ${title} forward`}
            className="text-muted hover:text-text hidden size-11 items-center justify-center rounded-full md:flex"
          >
            <Icon name="chevron-right" />
          </button>
        </div>
      </div>
      <ul
        ref={scroller}
        className="no-scrollbar page-gutter flex snap-x snap-mandatory scroll-px-(--page-gutter) gap-3 overflow-x-auto pt-2 pb-6"
      >
        {/* Children.map carries each child's key over to its <li>. */}
        {Children.map(children, (child) => (
          <li className={`shrink-0 snap-start ${itemClassName}`}>{child}</li>
        ))}
      </ul>
    </section>
  )
}

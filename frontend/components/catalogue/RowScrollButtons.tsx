'use client'

import { type MouseEvent } from 'react'

import { Icon } from '@/components/ui/Icon'

/** Pages the row this button sits in: its section's scrolling list, by 85% of its width. */
function page(e: MouseEvent<HTMLButtonElement>, dir: 1 | -1) {
  const el = e.currentTarget.closest('section')?.querySelector<HTMLElement>('[data-row-scroller]')
  if (!el) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: reduced ? 'auto' : 'smooth' })
}

/** Desktop previous/next buttons for a TitleRow, the row's only client code (D-035). */
export function RowScrollButtons({ title }: { title: string }) {
  return (
    <>
      <button
        type="button"
        onClick={(e) => page(e, -1)}
        aria-label={`Scroll ${title} back`}
        className="text-muted hover:text-text hidden size-11 items-center justify-center rounded-full md:flex"
      >
        <Icon name="chevron-left" />
      </button>
      <button
        type="button"
        onClick={(e) => page(e, 1)}
        aria-label={`Scroll ${title} forward`}
        className="text-muted hover:text-text hidden size-11 items-center justify-center rounded-full md:flex"
      >
        <Icon name="chevron-right" />
      </button>
    </>
  )
}

'use client'

import type { ReactNode } from 'react'

import { useScrolled } from '@/lib/hooks/useScrolled'

/**
 * The marketing pages' fixed header: a fade over the page top, and a solid bar as soon as
 * anything scrolls under it, so copy never shows through behind the buttons.
 */
export function MarketingHeader({ children }: { children: ReactNode }) {
  const scrolled = useScrolled(0)
  return (
    <header
      data-scrolled={scrolled ? 'true' : 'false'}
      className={`page-gutter fixed inset-x-0 top-0 z-(--z-nav) flex h-16 items-center gap-4 border-b transition-[background-color,border-color] duration-(--dur-base) ${
        scrolled ? 'bar' : 'border-transparent bg-gradient-to-b from-black/80 to-transparent'
      }`}
    >
      {children}
    </header>
  )
}

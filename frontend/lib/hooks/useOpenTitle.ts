'use client'

import { useRouter } from 'next/navigation'
import { useCallback } from 'react'

import { titleHref } from '@/lib/catalogue'
import { useUi } from '@/lib/store/ui'

/**
 * Opens a title's detail. Client navigation to /title/[slug] is intercepted into the modal over
 * the current page; the card's layoutId is remembered so the modal can morph out of it.
 */
export function useOpenTitle() {
  const router = useRouter()
  const setOpenedFrom = useUi((s) => s.setOpenedFrom)
  return useCallback(
    (slug: string, layoutId?: string) => {
      setOpenedFrom(layoutId ? { slug, layoutId } : null)
      router.push(titleHref({ slug }), { scroll: false })
    },
    [router, setOpenedFrom],
  )
}

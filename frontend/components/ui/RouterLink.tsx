'use client'

import { useRouter } from 'next/navigation'
import type { AnchorHTMLAttributes, MouseEvent } from 'react'

/**
 * A plain link that navigates in the app on an ordinary click, for first-load paths that cannot
 * afford `next/link` (about 2.5 KB gzipped; D-078). Modified clicks (new tab, download) and
 * other buttons keep the browser's default. No prefetching: use `next/link` elsewhere.
 */
export function RouterLink({
  href,
  onClick,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const router = useRouter()
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    e.preventDefault()
    router.push(href)
  }
  return <a href={href} onClick={go} {...rest} />
}

import Link from 'next/link'

import { BRAND_NAME } from '@/lib/brand'

/**
 * The wordmark: Inter 300, uppercase, wide tracking, with the mini orb as the logo dot.
 */
export function Wordmark({
  href = '/home',
  className = '',
}: {
  href?: string
  className?: string
}) {
  return (
    <Link
      href={href}
      aria-label={`${BRAND_NAME} home`}
      className={`inline-flex min-h-11 items-center gap-2.5 ${className}`}
    >
      <span className="orb-dot size-3 shrink-0" aria-hidden="true" />
      <span
        className="text-text font-sans text-sm uppercase sm:text-[15px]"
        style={{ letterSpacing: 'var(--brand-tracking)', fontWeight: 'var(--brand-weight)' }}
      >
        {BRAND_NAME}
      </span>
    </Link>
  )
}

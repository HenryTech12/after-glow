import Link from 'next/link'

import { UTILITY_NAV } from '@/lib/navigation'

/**
 * "Sign in" for guests, the profile avatar once signed in. Both are server-rendered; CSS shows
 * one from the pre-paint session hint (lib/session-hint.ts), so there is no client code and no
 * layout shift. Desktop only: phones reach the profile from the bottom bar.
 */
export function AccountLinks() {
  return (
    <>
      <Link
        href="/login"
        className="when-signed-out border-border-strong text-text ml-2 hidden h-11 items-center rounded-full border px-4 text-sm font-semibold hover:bg-white/8 md:inline-flex"
      >
        Sign in
      </Link>
      <Link
        href={UTILITY_NAV.profile.href}
        aria-label={UTILITY_NAV.profile.label}
        className="when-signed-in ml-1 hidden size-11 items-center justify-center md:inline-flex"
      >
        <span
          aria-hidden="true"
          className="me-avatar inline-flex size-8 items-center justify-center rounded-full text-sm font-bold"
        />
      </Link>
    </>
  )
}

import Link from 'next/link'
import type { ReactNode } from 'react'

import { Wordmark } from '@/components/ui/Wordmark'

/** Account pages: wordmark, one centred panel, a soft afterglow behind it; no app navigation. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative isolate min-h-dvh overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-40 -z-10 h-[34rem]"
        style={{
          background:
            'radial-gradient(60% 55% at 50% 40%, rgba(212,175,117,0.16), rgba(181,18,36,0.14) 45%, transparent 75%)',
        }}
      />
      <header className="page-gutter flex h-(--nav-height) items-center justify-between pt-[env(safe-area-inset-top)]">
        <Wordmark />
        <Link
          href="/home"
          className="when-signed-out text-text-2 hover:text-text inline-flex min-h-11 items-center text-sm font-medium"
        >
          Browse without account
        </Link>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="page-gutter flex flex-col items-center pt-6 pb-16 outline-none sm:pt-12"
      >
        {children}
      </main>
    </div>
  )
}

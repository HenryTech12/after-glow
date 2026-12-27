'use client'

import { useEffect } from 'react'

import { ErrorState } from '@/components/ui/States'

export default function RouteError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <main id="main" className="flex min-h-dvh items-center justify-center">
      <ErrorState
        title="This page hit a snag"
        description="Something went wrong while loading. Your place is safe; try again."
        onRetry={retry}
        action={
          // A full page load on purpose: it leaves the broken page's state behind, and keeps
          // next/link (about 2.5 KB) out of every route's first load (D-078).
          <a
            href="/home"
            className="border-border-strong text-text-2 hover:text-text inline-flex min-h-11 items-center rounded-full border px-6 font-semibold"
          >
            Go home
          </a>
        }
      />
    </main>
  )
}

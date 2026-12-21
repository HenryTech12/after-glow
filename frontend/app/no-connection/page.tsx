import type { Metadata } from 'next'

import { EmptyState } from '@/components/ui/States'
import { Wordmark } from '@/components/ui/Wordmark'

import { RetryConnection } from './RetryConnection'

export const metadata: Metadata = { title: 'Offline', robots: { index: false } }
// Fully static: the service worker precaches this page as the offline fallback.
export const dynamic = 'force-static'

export default function NoConnectionPage() {
  return (
    <main id="main" className="flex min-h-dvh flex-col">
      <div className="page-gutter flex h-(--nav-height) items-center">
        <Wordmark />
      </div>
      <EmptyState
        className="flex-1 justify-center"
        title="You’re offline"
        description="This page isn’t saved on your device yet. Reconnect and we’ll pick up where you left off."
        action={<RetryConnection />}
      />
    </main>
  )
}

import Link from 'next/link'

import { EmptyState } from '@/components/ui/States'
import { Wordmark } from '@/components/ui/Wordmark'

export default function NotFound() {
  return (
    <main id="main" className="flex min-h-dvh flex-col">
      <div className="page-gutter flex h-(--nav-height) items-center">
        <Wordmark />
      </div>
      <EmptyState
        className="flex-1 justify-center"
        title="We couldn’t find that page"
        description="The link may be broken, or the page may have moved."
        action={
          <Link
            href="/home"
            className="bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-6 font-semibold"
          >
            Back to home
          </Link>
        }
      />
    </main>
  )
}

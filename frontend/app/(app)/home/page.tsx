import type { Metadata } from 'next'

import { EmptyState } from '@/components/ui/States'

export const metadata: Metadata = { title: 'Home' }

/**
 * Home. Rows (hero, Continue watching, Top 10, Moments…) render here once the catalogue
 * has titles; with an empty catalogue this is the designed empty state.
 */
export default function HomePage() {
  return (
    <div className="pt-(--nav-height)">
      <h1 className="sr-only">Home</h1>
      <EmptyState
        className="min-h-[70svh] justify-center"
        title="Nothing showing yet"
        description="The catalogue is empty. Films and series appear here as soon as they are published."
      />
    </div>
  )
}

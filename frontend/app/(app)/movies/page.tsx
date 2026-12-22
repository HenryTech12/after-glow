import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'

export const metadata: Metadata = { title: 'Movies' }
export const revalidate = 300

const PRESET = { kind: 'movie' } as const

export default async function MoviesPage() {
  const facets = await api.facets()
  return (
    // Filters live in the URL; the grid renders on the client once the query string is known.
    <Suspense fallback={<BrowseSkeleton heading="Movies" />}>
      <QueryProvider>
        <BrowseView
          heading="Movies"
          description="Films from Lagos to Seoul, Mumbai to Los Angeles."
          preset={PRESET}
          initialFacets={facets}
        />
      </QueryProvider>
    </Suspense>
  )
}

import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'

export const metadata: Metadata = { title: 'Discover' }
export const revalidate = 300

const PRESET = {}

export default async function DiscoverPage() {
  const facets = await api.facets()
  return (
    // Filters live in the URL; the grid renders on the client once the query string is known.
    <Suspense fallback={<BrowseSkeleton heading="Discover" />}>
      <QueryProvider>
        <BrowseView
          heading="Discover"
          description="Browse by region, language and mood."
          preset={PRESET}
          initialFacets={facets}
          showKind
        />
      </QueryProvider>
    </Suspense>
  )
}

import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'

export const metadata: Metadata = { title: 'Series' }
export const revalidate = 300

const PRESET = { kind: 'series' } as const

export default async function SeriesPage() {
  const facets = await api.facets()
  return (
    // Filters live in the URL; the grid renders on the client once the query string is known.
    <Suspense fallback={<BrowseSkeleton heading="Series" />}>
      <QueryProvider>
        <BrowseView
          heading="Series"
          description="Seasons worth staying up for, from every corner of the world."
          preset={PRESET}
          initialFacets={facets}
        />
      </QueryProvider>
    </Suspense>
  )
}

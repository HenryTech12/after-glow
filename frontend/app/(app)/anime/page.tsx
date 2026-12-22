import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'

export const metadata: Metadata = { title: 'Anime' }
export const revalidate = 300

const PRESET = { genre: 'anime' } as const

export default async function AnimePage() {
  const facets = await api.facets()
  return (
    // Filters live in the URL; the grid renders on the client once the query string is known.
    <Suspense fallback={<BrowseSkeleton heading="Anime" />}>
      <QueryProvider>
        <BrowseView
          heading="Anime"
          description="Original anime series and films, subbed and dubbed."
          preset={PRESET}
          initialFacets={facets}
        />
      </QueryProvider>
    </Suspense>
  )
}

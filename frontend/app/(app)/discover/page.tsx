import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'
import { type BrowsePreset, toQuery, toSearchParams } from '@/lib/browse'

type SearchParams = Record<string, string | string[] | undefined>

export const metadata: Metadata = { title: 'Discover' }

const PRESET: BrowsePreset = {}

// Rendered per request from the URL's filters, so the first page of results is in the HTML
// and does not wait for JavaScript (D-055).
export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const query = toQuery(toSearchParams(await searchParams), PRESET)
  const [facets, page] = await Promise.all([api.facets(), api.titles(query)])
  return (
    <Suspense fallback={<BrowseSkeleton heading="Discover" />}>
      <QueryProvider>
        <BrowseView
          heading="Discover"
          description="Browse by region, language and mood."
          preset={PRESET}
          initialFacets={facets}
          firstPage={{ query, page }}
          showKind
        />
      </QueryProvider>
    </Suspense>
  )
}

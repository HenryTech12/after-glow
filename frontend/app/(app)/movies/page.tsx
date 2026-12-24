import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BrowseSkeleton, BrowseView } from '@/components/browse/BrowseView'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { api } from '@/lib/api/client'
import { toQuery, toSearchParams } from '@/lib/browse'

type SearchParams = Record<string, string | string[] | undefined>

export const metadata: Metadata = { title: 'Movies' }

const PRESET = { kind: 'movie' } as const

// Rendered per request from the URL's filters, so the first page of results is in the HTML
// and does not wait for JavaScript (D-055).
export default async function MoviesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const query = toQuery(toSearchParams(await searchParams), PRESET)
  const [facets, page] = await Promise.all([api.facets(), api.titles(query)])
  return (
    <Suspense fallback={<BrowseSkeleton heading="Movies" />}>
      <QueryProvider>
        <BrowseView
          heading="Movies"
          description="Films from Lagos to Seoul, Mumbai to Los Angeles."
          preset={PRESET}
          initialFacets={facets}
          firstPage={{ query, page }}
        />
      </QueryProvider>
    </Suspense>
  )
}

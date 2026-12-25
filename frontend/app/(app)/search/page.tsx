import type { Metadata } from 'next'
import { Suspense } from 'react'

import { SearchView } from '@/components/search/SearchView'
import { Skeleton } from '@/components/ui/Skeleton'
import { api } from '@/lib/api/server'

export const metadata: Metadata = { title: 'Search' }

type SearchParams = Record<string, string | string[] | undefined>

// Rendered per request, so a shared search link and the popular list are in the HTML and the
// page fetches on the client only once the query changes (D-057). A failed server fetch is
// left to the client, which shows its error with Retry.
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const raw = (await searchParams).q
  const query = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? ''
  const [popular, results] = await Promise.all([
    api.popularSearches().catch(() => null),
    query ? api.search(query, 40).catch(() => null) : Promise.resolve(null),
  ])
  return (
    <Suspense
      fallback={
        <div className="page-gutter mx-auto max-w-6xl pt-(--nav-height)">
          <Skeleton className="mt-6 h-14 rounded-full" />
        </div>
      }
    >
      <SearchView initial={{ query, results, popular }} />
    </Suspense>
  )
}

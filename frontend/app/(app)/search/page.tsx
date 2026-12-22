import type { Metadata } from 'next'
import { Suspense } from 'react'

import { QueryProvider } from '@/components/providers/QueryProvider'
import { SearchView } from '@/components/search/SearchView'
import { Skeleton } from '@/components/ui/Skeleton'

export const metadata: Metadata = { title: 'Search' }

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className="page-gutter mx-auto max-w-6xl pt-(--nav-height)">
          <Skeleton className="mt-6 h-14 rounded-full" />
        </div>
      }
    >
      <QueryProvider>
        <SearchView />
      </QueryProvider>
    </Suspense>
  )
}

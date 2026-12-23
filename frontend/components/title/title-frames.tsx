import type { ReactNode } from 'react'

import { Skeleton } from '@/components/ui/Skeleton'
import type { TitleDetail } from '@/lib/api/types'

// The frames of the title's lazily loaded sections (TitleExtras): shared by the sections and by
// their placeholders, so a placeholder is the section's own loading state, with no layout shift
// when the code arrives (D-052). No data fetching or animation code here.

export function ReviewsFrame({ title, children }: { title: TitleDetail; children: ReactNode }) {
  return (
    <section aria-labelledby="reviews-heading" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="reviews-heading" className="text-text text-base font-semibold">
          Ratings and reviews
        </h3>
        <p className="text-muted text-sm">
          <span className="text-text font-semibold">{title.rating.toFixed(1)}</span> / 5 from{' '}
          {title.rating_count.toLocaleString()} ratings
        </p>
      </div>
      {children}
    </section>
  )
}

export function ReviewsSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-20" />
      <Skeleton className="h-20" />
    </div>
  )
}

export function ReviewsLoading({ title }: { title: TitleDetail }) {
  return (
    <ReviewsFrame title={title}>
      <ReviewsSkeleton />
    </ReviewsFrame>
  )
}

export function SimilarFrame({ children }: { children: ReactNode }) {
  return (
    <section aria-labelledby="similar-heading" className="flex flex-col gap-3">
      <h3 id="similar-heading" className="text-text text-base font-semibold">
        More like this
      </h3>
      {children}
    </section>
  )
}

export function SimilarSkeleton() {
  return (
    <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="aspect-[2/3]" />
      ))}
    </div>
  )
}

export function SimilarLoading() {
  return (
    <SimilarFrame>
      <SimilarSkeleton />
    </SimilarFrame>
  )
}

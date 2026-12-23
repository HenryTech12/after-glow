'use client'

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { MotionRoot } from '@/components/motion/MotionRoot'
import { QueryProvider } from '@/components/providers/QueryProvider'
import {
  ReviewsFrame,
  ReviewsSkeleton,
  SimilarFrame,
  SimilarSkeleton,
} from '@/components/title/title-frames'
import { Icon } from '@/components/ui/Icon'
import { ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import { qk } from '@/lib/api/query'
import type { Review, TitleDetail } from '@/lib/api/types'

// The title's below-the-fold sections that fetch on the client or animate: loaded lazily by
// TitleDetailBody as they near the viewport (D-052).

function Stars({ value }: { value: number }) {
  return (
    <span className="text-gold-text inline-flex" aria-label={`${value} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Icon
          key={i}
          name="star"
          className={`size-4 ${i < value ? 'fill-current' : 'opacity-40'}`}
        />
      ))}
    </span>
  )
}

function ReviewItem({ review }: { review: Review }) {
  const [revealed, setRevealed] = useState(!review.spoiler)
  return (
    <li className="bg-surface-2 flex flex-col gap-2 rounded-[var(--radius-md)] p-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-text font-medium">{review.author}</span>
        <Stars value={review.rating} />
      </div>
      {revealed ? (
        <p className="text-text-2 text-sm">{review.body}</p>
      ) : (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="bg-bg/60 text-muted min-h-11 rounded-[var(--radius-sm)] px-3 text-left text-sm italic"
        >
          This review contains spoilers. Tap to reveal.
        </button>
      )}
      <p className="text-muted text-xs">
        {new Date(review.created_at).toLocaleDateString(undefined, { dateStyle: 'medium' })} ·{' '}
        {review.helpful_count} found this helpful
      </p>
    </li>
  )
}

function ReviewsList({ title }: { title: TitleDetail }) {
  const reviews = useQuery({
    queryKey: qk.reviews(title.id),
    queryFn: ({ signal }) => api.reviews(title.id, signal),
  })
  return (
    <ReviewsFrame title={title}>
      {reviews.isPending ? (
        <ReviewsSkeleton />
      ) : reviews.isError ? (
        <ErrorState title="Reviews didn’t load" onRetry={() => void reviews.refetch()} />
      ) : (
        <ul className="flex flex-col gap-2">
          {reviews.data.items.map((r) => (
            <ReviewItem key={r.id} review={r} />
          ))}
        </ul>
      )}
    </ReviewsFrame>
  )
}

function SimilarList({ title }: { title: TitleDetail }) {
  const similar = useQuery({
    queryKey: qk.similar(title.id),
    queryFn: ({ signal }) => api.similar(title.id, signal),
  })
  return (
    <SimilarFrame>
      {similar.isPending ? (
        <SimilarSkeleton />
      ) : similar.isError ? (
        <ErrorState title="Suggestions didn’t load" onRetry={() => void similar.refetch()} />
      ) : (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {similar.data.items.slice(0, 8).map((t) => (
            <li key={t.id}>
              <TitleCard
                title={t}
                context={`similar-${title.slug}`}
                sizes="(min-width: 640px) 25vw, 33vw"
              />
            </li>
          ))}
        </ul>
      )}
    </SimilarFrame>
  )
}

export function Reviews({ title }: { title: TitleDetail }) {
  return (
    <QueryProvider>
      <ReviewsList title={title} />
    </QueryProvider>
  )
}

/** Its title cards tilt and morph into the detail view, so it brings its own motion island. */
export function MoreLikeThis({ title }: { title: TitleDetail }) {
  return (
    <QueryProvider>
      <MotionRoot>
        <SimilarList title={title} />
      </MotionRoot>
    </QueryProvider>
  )
}

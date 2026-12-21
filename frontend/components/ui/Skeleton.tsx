/** Shimmering placeholder. Static under reduced motion (see globals.css). */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton rounded-md ${className}`} />
}

/** A row of 2:3 poster placeholders with a heading bar, matching the real row's footprint. */
export function PosterRowSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="space-y-3">
      <Skeleton className="h-5 w-48" />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: count }, (_, i) => (
          <Skeleton
            key={i}
            className="aspect-[2/3] w-[34vw] shrink-0 rounded-lg sm:w-[22vw] md:w-[16vw] lg:w-[12vw]"
          />
        ))}
      </div>
    </div>
  )
}

/** Hero placeholder reserving the hero's exact height so nothing shifts (CLS). */
export function HeroSkeleton() {
  return (
    <div className="bg-surface relative h-[72svh] min-h-[420px] w-full overflow-hidden">
      <div className="page-gutter absolute inset-x-0 bottom-[12%] space-y-4">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-12 w-[min(560px,80%)]" />
        <Skeleton className="h-4 w-[min(420px,70%)]" />
        <div className="flex gap-3 pt-2">
          <Skeleton className="h-12 w-32 rounded-full" />
          <Skeleton className="h-12 w-32 rounded-full" />
        </div>
      </div>
    </div>
  )
}

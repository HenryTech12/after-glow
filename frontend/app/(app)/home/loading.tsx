import { HeroSkeleton, PosterRowSkeleton } from '@/components/ui/Skeleton'

export default function HomeLoading() {
  return (
    <div aria-busy="true" aria-label="Loading home">
      <HeroSkeleton />
      <div className="page-gutter mt-8 space-y-10">
        <PosterRowSkeleton />
        <PosterRowSkeleton />
      </div>
    </div>
  )
}

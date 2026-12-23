'use client'

import { type ReactNode, Suspense, lazy } from 'react'

import { DeferredSection } from '@/components/ui/DeferredSection'
import type { HomeData } from '@/lib/home'

// Home's below-the-fold sections, mounted as they near the viewport (D-031). React.lazy starts
// the download only when a DeferredSection first renders a section (next/dynamic would
// preload); one module holds all three, so it downloads once (D-035). The placeholders are
// server-rendered and passed in, so their markup costs no JavaScript.

const Top10 = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeTop10 })))
const Moments = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeMoments })))
const Row = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeRow })))

function Deferred({ placeholder, children }: { placeholder: ReactNode; children: ReactNode }) {
  return (
    <DeferredSection placeholder={placeholder}>
      <Suspense fallback={placeholder}>{children}</Suspense>
    </DeferredSection>
  )
}

export function LazyTop10({
  top10,
  placeholder,
}: {
  top10: HomeData['top10']
  placeholder: ReactNode
}) {
  return (
    <Deferred placeholder={placeholder}>
      <Top10 top10={top10} />
    </Deferred>
  )
}

export function LazyMoments({
  moments,
  placeholder,
}: {
  moments: HomeData['moments']
  placeholder: ReactNode
}) {
  return (
    <Deferred placeholder={placeholder}>
      <Moments moments={moments} />
    </Deferred>
  )
}

export function LazyRow({
  row,
  placeholder,
}: {
  row: HomeData['rows'][number]
  placeholder: ReactNode
}) {
  return (
    <Deferred placeholder={placeholder}>
      <Row row={row} />
    </Deferred>
  )
}

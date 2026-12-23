'use client'

import { type ReactNode, Suspense, lazy, useSyncExternalStore } from 'react'

import { DeferredSection } from '@/components/ui/DeferredSection'
import type { HomeData } from '@/lib/home'
import {
  PERSONAL_BECAUSE,
  PERSONAL_CONTINUE,
  PROGRESS_KEY,
  personalFlags,
} from '@/lib/home-personal'

// Home's below-the-fold sections, mounted as they near the viewport (D-031). React.lazy starts
// the download only when a DeferredSection first renders a section (next/dynamic would
// preload); one module holds all three, so it downloads once (D-035). The placeholders are
// server-rendered and passed in, so their markup costs no JavaScript.

const Top10 = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeTop10 })))
const Moments = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeMoments })))
const Row = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeRow })))
// Personal rows load only for viewers with saved progress (never on a first visit).
const Continue = lazy(() =>
  import('./HomePersonalRows').then((mod) => ({ default: mod.ContinueWatchingRow })),
)
const Because = lazy(() =>
  import('./HomePersonalRows').then((mod) => ({ default: mod.BecauseYouWatchedRow })),
)

// Party sections: only for a signed-in viewer (the pre-paint session hint, D-039).
const InviteBanner = lazy(() =>
  import('./HomeParties').then((mod) => ({ default: mod.PartyInviteBanner })),
)
const LiveNow = lazy(() => import('./HomeParties').then((mod) => ({ default: mod.LiveNowRow })))
const readSigned = () => document.documentElement.hasAttribute('data-signed')

export function LazyPartyInvite() {
  const signed = useSyncExternalStore(noopSubscribe, readSigned, () => false)
  if (!signed) return null
  return (
    <Suspense fallback={null}>
      <InviteBanner />
    </Suspense>
  )
}

export function LazyLiveNow() {
  const signed = useSyncExternalStore(noopSubscribe, readSigned, () => false)
  if (!signed) return null
  return (
    <Suspense fallback={null}>
      <LiveNow />
    </Suspense>
  )
}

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

const noopSubscribe = () => () => {}
const readFlags = () => personalFlags(localStorage.getItem(PROGRESS_KEY))

/**
 * Continue watching and Because you watched, from progress saved on this device. Until the
 * client knows (server render and hydration) the placeholders render hidden; the pre-paint
 * script in HomeView shows them when progress exists, so the rows arrive without a shift.
 */
export function LazyPersonal({
  continuePlaceholder,
  becausePlaceholder,
}: {
  continuePlaceholder: ReactNode
  becausePlaceholder: ReactNode
}) {
  const flags = useSyncExternalStore(noopSubscribe, readFlags, () => -1)
  if (flags === -1) {
    return (
      <>
        <div className="personal-slot" data-slot="cw">
          {continuePlaceholder}
        </div>
        <div className="personal-slot" data-slot="byw">
          {becausePlaceholder}
        </div>
      </>
    )
  }
  return (
    <>
      {flags & PERSONAL_CONTINUE ? (
        <Suspense fallback={continuePlaceholder}>
          <Continue placeholder={continuePlaceholder} />
        </Suspense>
      ) : null}
      {flags & PERSONAL_BECAUSE ? (
        <Suspense fallback={becausePlaceholder}>
          <Because placeholder={becausePlaceholder} />
        </Suspense>
      ) : null}
    </>
  )
}

'use client'

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { foodApi } from '@/lib/api/food'
import type { FoodOrder } from '@/lib/api/types'
import { useSession } from '@/lib/session'

const FoodSheet = lazy(() => import('./FoodSheet').then((m) => ({ default: m.FoodSheet })))

const POLL_MS = 20_000
const SLOW_POLL_MS = 60_000
const WORDS: Record<string, string> = {
  confirmed: 'Confirmed',
  preparing: 'Being prepared',
  picked_up: 'Picked up',
  arriving: 'Almost there',
  delivered: 'Delivered',
}

function host(from: HTMLElement | null, variant: 'player' | 'page'): HTMLElement {
  const player = variant === 'player' ? from?.closest<HTMLElement>('[data-testid="player"]') : null
  return player ?? document.body
}

const word = (o: FoodOrder) =>
  o.payment === 'pending'
    ? 'Confirming payment'
    : o.payment === 'failed'
      ? 'Payment failed'
      : (WORDS[o.status ?? ''] ?? (o.status ? o.status.replace(/_/g, ' ') : 'Placed'))

/**
 * "Hungry?" (P5): a button that opens the order sheet (loaded on first tap), and a small pill
 * that follows the newest order. The pill asks our API every 20 s while the tab is visible and
 * stops once the order is delivered or its payment failed; it never touches the video.
 * Accounts only, never kids profiles.
 */
export default function FoodLauncher({
  titleId,
  partyId = null,
  people = 1,
  onOpen,
  variant = 'player',
}: {
  titleId: string | null
  partyId?: string | null
  people?: number
  /** The watch page pauses the film; a party leaves its sync alone. */
  onOpen?: () => void
  /** In the player the sheet opens over the film's right side; on a page, over the page. */
  variant?: 'player' | 'page'
}) {
  const { info } = useSession()
  const allowed = Boolean(info.user && info.profile && !info.profile.kids)
  const [open, setOpen] = useState(false)
  const [order, setOrder] = useState<FoodOrder | null>(null)
  const timer = useRef<number | null>(null)
  const [target, setTarget] = useState<HTMLElement | null>(null)

  // The newest order of the last 12 hours, once, a little after the page settles.
  useEffect(() => {
    if (!allowed) return
    let live = true
    const idle = window.setTimeout(() => {
      foodApi.orders().then(
        (items) =>
          live && setOrder(items.find((o) => !o.delivered && o.payment !== 'failed') ?? null),
        () => undefined,
      )
    }, 4000)
    return () => {
      live = false
      window.clearTimeout(idle)
    }
  }, [allowed])

  const active = order && !order.delivered && order.payment !== 'failed' ? order.id : null
  useEffect(() => {
    if (!active) return
    let live = true
    const tick = (delay: number) => {
      timer.current = window.setTimeout(() => {
        if (document.hidden) return tick(delay)
        foodApi.order(active).then(
          (o) => {
            if (!live) return
            setOrder(o)
            if (!o.delivered && o.payment !== 'failed') tick(POLL_MS)
          },
          () => live && tick(SLOW_POLL_MS),
        )
      }, delay)
    }
    tick(POLL_MS)
    return () => {
      live = false
      if (timer.current) window.clearTimeout(timer.current)
    }
  }, [active])

  const onOrder = useCallback((o: FoodOrder) => setOrder(o), [])

  if (!allowed) return null

  const sheet = open && (
    <Suspense
      fallback={<div aria-busy="true" className="bg-surface h-full w-full animate-pulse" />}
    >
      <FoodSheet
        titleId={titleId}
        partyId={partyId}
        people={people}
        onClose={() => setOpen(false)}
        onOrder={onOrder}
      />
    </Suspense>
  )
  const panel = sheet && (
    <div
      className={
        variant === 'page'
          ? 'fixed inset-y-0 right-0 z-50 w-full max-w-sm sm:w-96'
          : 'absolute inset-y-0 right-0 z-20 w-full max-w-sm cursor-auto select-text sm:w-96'
      }
    >
      {sheet}
    </div>
  )

  return (
    <>
      <button
        type="button"
        aria-label="Hungry? Order food"
        aria-expanded={open}
        onClick={(e) => {
          if (!open) {
            onOpen?.()
            setTarget(host(e.currentTarget, variant))
          }
          setOpen((o) => !o)
        }}
        className={
          variant === 'page'
            ? 'border-border-strong inline-flex min-h-11 items-center gap-2 rounded-full border px-4 font-semibold hover:bg-white/8'
            : 'focus-visible:outline-accent inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold hover:bg-white/15'
        }
      >
        <span aria-hidden="true">🍔</span>
        <span className={variant === 'player' ? 'hidden sm:inline' : undefined}>Hungry?</span>
      </button>
      {order && (
        <span
          role="status"
          className="bg-surface-2/90 inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold"
        >
          <span aria-hidden="true">🛵</span>
          <span>Food: {word(order)}</span>
        </span>
      )}
      {panel && target && createPortal(panel, target)}
    </>
  )
}

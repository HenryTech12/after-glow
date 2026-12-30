'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { ApiError } from '@/lib/api/client'
import {
  argsFor,
  cartLines,
  entries,
  foodApi,
  glowPick,
  money,
  type FoodEntry,
} from '@/lib/api/food'
import type { FoodOrder, FoodQuote, FoodRole, FoodTool } from '@/lib/api/types'

type Step =
  | { kind: 'loading' }
  | { kind: 'unlinked' }
  | { kind: 'address'; options: FoodEntry[] }
  | { kind: 'restaurant'; options: FoodEntry[] }
  | { kind: 'menu'; items: FoodEntry[] }
  | { kind: 'quote'; quote: FoodQuote }
  | { kind: 'placed'; order: FoodOrder }

const STEP_TITLES: Record<Step['kind'], string> = {
  loading: 'Hungry?',
  unlinked: 'Hungry?',
  address: 'Where should it go?',
  restaurant: 'Choose a restaurant',
  menu: 'Menu',
  quote: 'Check your order',
  placed: 'Your order',
}

const text = (err: unknown) =>
  err instanceof ApiError ? err.message : 'We couldn’t reach Chowdeck. Try again.'

/**
 * Ordering food with Chowdeck (P5, D-129 to D-133): address → restaurant → menu → cart → the
 * price from prepare_checkout → an explicit "Place order" tap. Tools and their arguments come
 * from what Chowdeck lists. Glow can fill the cart; only the person's tap places an order.
 */
export function FoodSheet({
  titleId,
  partyId,
  people = 1,
  onClose,
  onOrder,
}: {
  titleId: string | null
  partyId: string | null
  people?: number
  onClose: () => void
  onOrder: (order: FoodOrder) => void
}) {
  const [step, setStep] = useState<Step>({ kind: 'loading' })
  // A ref, not state: the tools never change what is drawn, and the first load runs once.
  const tools = useRef<Partial<Record<FoodRole, FoodTool>>>({})
  const [known, setKnown] = useState<Record<string, unknown>>({})
  const [cart, setCart] = useState<{ name: string; quantity: number; amount: number }[]>([])
  const [qty, setQty] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tellParty, setTellParty] = useState(true)
  const [glowNote, setGlowNote] = useState<string | null>(null)
  const [menu, setMenu] = useState<FoodEntry[]>([])
  const tapKey = useRef<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  const run = useCallback(async (role: FoodRole, values: Record<string, unknown>) => {
    const tool = tools.current[role]
    if (!tool) throw new Error('Chowdeck doesn’t offer this step right now.')
    const args = argsFor(tool.input_schema, values)
    if (!args) throw new Error('Chowdeck asked for something we can’t fill in.')
    return foodApi.call(tool.name, args)
  }, [])

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error && !(err instanceof ApiError) ? err.message : text(err))
      if (err instanceof ApiError && ['FOOD_NOT_LINKED', 'FOOD_LINK_EXPIRED'].includes(err.code))
        setStep({ kind: 'unlinked' })
    } finally {
      setBusy(false)
    }
  }, [])

  const start = useCallback(
    () =>
      guard(async () => {
        const link = await foodApi.link()
        if (!link.linked) return setStep({ kind: 'unlinked' })
        const list = await foodApi.tools()
        const byRole: Partial<Record<FoodRole, FoodTool>> = {}
        for (const t of list) byRole[t.role] ??= t
        tools.current = byRole
        const result = await run('addresses', {})
        setStep({ kind: 'address', options: entries(result) })
      }),
    [guard, run],
  )

  useEffect(() => {
    const t = window.setTimeout(() => void start(), 0)
    return () => window.clearTimeout(t)
  }, [start])
  useEffect(() => heading.current?.focus(), [step.kind])

  const link = () =>
    guard(async () => {
      const here = window.location.pathname + window.location.search
      const { authorize_url } = await foodApi.startLink(here)
      window.location.assign(authorize_url)
    })

  const chooseAddress = (a: FoodEntry) =>
    guard(async () => {
      const next = { ...known, address_id: a.id }
      setKnown(next)
      setStep({ kind: 'restaurant', options: entries(await run('restaurants', next)) })
    })

  const chooseRestaurant = (r: FoodEntry) =>
    guard(async () => {
      const next = { ...known, restaurant_id: r.id, vendor_id: r.id, store_id: r.id }
      setKnown(next)
      setQty({})
      setCart([])
      setGlowNote(null)
      const items = entries(await run('menu', next))
      setMenu(items)
      setStep({ kind: 'menu', items })
    })

  const setItem = (item: FoodEntry, quantity: number) =>
    guard(async () => {
      const result = await run('cart_add', { ...known, item_id: item.id, quantity })
      setQty((q) => ({ ...q, [item.id]: quantity }))
      setCart(cartLines(result))
    })

  const glow = (items: FoodEntry[]) =>
    guard(async () => {
      const pick = glowPick(items, people)
      let result: unknown = null
      for (const p of pick) {
        result = await run('cart_add', { ...known, item_id: p.item.id, quantity: p.quantity })
        setQty((q) => ({ ...q, [p.item.id]: p.quantity }))
      }
      if (result) setCart(cartLines(result))
      setGlowNote(
        pick.length
          ? `Glow picked ${pick.map((p) => `${p.quantity} × ${p.item.name}`).join(' and ')}${people > 1 ? ` for ${people}` : ''}. Change anything you like: nothing is ordered until you tap Place order.`
          : 'Glow couldn’t find priced dishes on this menu.',
      )
    })

  const review = () =>
    guard(async () => {
      const tool = tools.current.prepare
      if (!tool) throw new Error('Chowdeck doesn’t offer checkout right now.')
      const args = argsFor(tool.input_schema, known) ?? {}
      const quote = await foodApi.quote({
        arguments: args,
        title_id: titleId,
        party_id: partyId,
        tell_party: Boolean(partyId && tellParty),
      })
      tapKey.current = null
      setStep({ kind: 'quote', quote })
    })

  const placeOrder = (quote: FoodQuote) =>
    guard(async () => {
      tapKey.current ??= crypto.randomUUID()
      const order = await foodApi.place(quote.id, tapKey.current)
      setStep({ kind: 'placed', order })
      onOrder(order)
    })

  // While the payment is waiting, ask now and then (the API asks Chowdeck at most every 15 s).
  const placed = step.kind === 'placed' ? step.order : null
  useEffect(() => {
    if (!placed || placed.payment !== 'pending') return
    const timer = window.setTimeout(() => {
      foodApi.order(placed.id).then(
        (order) => {
          setStep({ kind: 'placed', order })
          onOrder(order)
        },
        () => setStep({ kind: 'placed', order: { ...placed } }),
      )
    }, 8000)
    return () => window.clearTimeout(timer)
  }, [placed, onOrder])

  const total = cart.reduce((a, l) => a + l.amount, 0)
  const currency =
    step.kind === 'menu' ? (step.items.find((i) => i.currency)?.currency ?? 'NGN') : 'NGN'

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="food-heading"
      className="bg-surface/95 border-border flex h-full w-full flex-col overflow-hidden border-l backdrop-blur"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="border-border flex items-center gap-2 border-b px-4 py-3">
        <h2
          id="food-heading"
          ref={heading}
          tabIndex={-1}
          className="font-display mr-auto text-lg font-semibold"
        >
          {STEP_TITLES[step.kind]}
        </h2>
        <span className="text-text-2 text-xs">with Chowdeck</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close food ordering"
          className="inline-flex size-11 items-center justify-center rounded-full hover:bg-white/10"
        >
          ✕
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 text-sm" aria-busy={busy || undefined}>
        {error && (
          <div
            role="alert"
            className="bg-surface-2 mb-4 flex items-start justify-between gap-3 rounded-xl p-3"
          >
            <p>{error}</p>
            {step.kind === 'loading' && (
              <button
                type="button"
                onClick={() => void start()}
                className="text-accent-text font-semibold"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {step.kind === 'loading' && !error && (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="bg-surface-2 h-14 animate-pulse rounded-xl" />
            ))}
          </div>
        )}

        {step.kind === 'unlinked' && (
          <div className="flex flex-col gap-3">
            <p>
              Order from restaurants near you without leaving the film. Link your Chowdeck account
              once: you sign in on Chowdeck’s own page, and we never see your Chowdeck password.
            </p>
            <button
              type="button"
              onClick={() => void link()}
              disabled={busy}
              className={primaryButton}
            >
              Link Chowdeck
            </button>
          </div>
        )}

        {(step.kind === 'address' || step.kind === 'restaurant') && (
          <ul className="flex flex-col gap-2">
            {step.options.length === 0 && (
              <li className="text-text-2">
                {step.kind === 'address'
                  ? 'No saved addresses yet. Add one in the Chowdeck app, then try again.'
                  : 'No restaurants deliver there right now.'}
              </li>
            )}
            {step.options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void (step.kind === 'address' ? chooseAddress(o) : chooseRestaurant(o))
                  }
                  className="bg-surface-2 hover:bg-surface-2/70 flex min-h-14 w-full flex-col items-start justify-center rounded-xl px-4 py-2 text-left"
                >
                  <span className="font-semibold">{o.name}</span>
                  {o.detail && <span className="text-text-2 text-xs">{o.detail}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}

        {step.kind === 'menu' && (
          <div className="flex flex-col gap-4">
            <button
              type="button"
              onClick={() => void glow(step.items)}
              disabled={busy}
              className={secondaryButton}
            >
              <span aria-hidden="true" className="text-gold">
                ✦
              </span>{' '}
              Let Glow pick{people > 1 ? ` for ${people}` : ''}
            </button>
            {glowNote && (
              <p className="text-gold-text text-xs" role="status">
                {glowNote}
              </p>
            )}
            <ul className="flex flex-col gap-2">
              {step.items.map((item) => {
                const n = qty[item.id] ?? 0
                return (
                  <li
                    key={item.id}
                    className="bg-surface-2 flex items-center gap-3 rounded-xl px-4 py-2"
                  >
                    <div className="mr-auto">
                      <p className="font-semibold">{item.name}</p>
                      {item.price !== null && (
                        <p className="text-text-2 text-xs">
                          {money(item.price, item.currency ?? currency)}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`One fewer ${item.name}`}
                      disabled={busy || n === 0}
                      onClick={() => void setItem(item, n - 1)}
                      className="inline-flex size-11 items-center justify-center rounded-full border border-white/20 disabled:opacity-40"
                    >
                      −
                    </button>
                    <span aria-label={`${n} in cart`} className="w-5 text-center tabular-nums">
                      {n}
                    </span>
                    <button
                      type="button"
                      aria-label={`One more ${item.name}`}
                      disabled={busy}
                      onClick={() => void setItem(item, n + 1)}
                      className="inline-flex size-11 items-center justify-center rounded-full border border-white/20"
                    >
                      +
                    </button>
                  </li>
                )
              })}
            </ul>
            {cart.length > 0 && (
              <div className="border-border border-t pt-3">
                <p className="text-text-2 text-xs">In your cart</p>
                <ul>
                  {cart.map((l) => (
                    <li key={l.name} className="flex justify-between">
                      <span>
                        {l.quantity} × {l.name}
                      </span>
                      <span className="tabular-nums">{money(l.amount, currency)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-1 flex justify-between font-semibold">
                  <span>Food</span>
                  <span className="tabular-nums">{money(total, currency)}</span>
                </p>
              </div>
            )}
            {partyId && (
              <label className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  checked={tellParty}
                  onChange={(e) => setTellParty(e.target.checked)}
                  className="size-5"
                />
                Tell the party I ordered (no address or dishes are shared)
              </label>
            )}
            <button
              type="button"
              onClick={() => void review()}
              disabled={busy || cart.length === 0}
              className={primaryButton}
            >
              Review order
            </button>
          </div>
        )}

        {step.kind === 'quote' && (
          <div className="flex flex-col gap-3">
            <ul>
              {step.quote.lines.map((l) => (
                <li key={l.name} className="flex justify-between">
                  <span>
                    {l.quantity} × {l.name}
                  </span>
                  <span className="tabular-nums">{money(l.amount_minor, step.quote.currency)}</span>
                </li>
              ))}
            </ul>
            <ul className="text-text-2 border-border border-t pt-2">
              {step.quote.fees.map((f) => (
                <li key={f.label} className="flex justify-between">
                  <span>{f.label}</span>
                  <span className="tabular-nums">{money(f.amount_minor, step.quote.currency)}</span>
                </li>
              ))}
            </ul>
            <p className="border-border flex justify-between border-t pt-2 text-lg font-bold">
              <span>Total</span>
              <span className="tabular-nums" data-testid="food-total">
                {money(step.quote.amount_minor, step.quote.currency)}
              </span>
            </p>
            {step.quote.eta_min && (
              <p className="text-text-2">Arrives in about {step.quote.eta_min} minutes.</p>
            )}
            <p className="text-text-2 text-xs">
              This price is from Chowdeck and holds until{' '}
              {new Date(step.quote.expires_at).toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
              })}
              . Tapping Place order orders it on your Chowdeck account.
            </p>
            <button
              type="button"
              onClick={() => void placeOrder(step.quote)}
              disabled={busy}
              className={primaryButton}
            >
              Place order · {money(step.quote.amount_minor, step.quote.currency)}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setStep({ kind: 'menu', items: menu })}
              className={secondaryButton}
            >
              Change order
            </button>
          </div>
        )}

        {step.kind === 'placed' && (
          <div className="flex flex-col gap-3" role="status">
            {step.order.payment === 'paid' && (
              <>
                <p className="text-lg font-semibold">Order placed and paid.</p>
                <p className="text-text-2">
                  {money(step.order.amount_minor, step.order.currency)} · We’ll show its progress in
                  the player.
                  {step.order.told_party ? ' The party knows you ordered.' : ''}
                </p>
              </>
            )}
            {step.order.payment === 'pending' && (
              <>
                <p className="text-lg font-semibold">
                  Waiting for Chowdeck to confirm your payment…
                </p>
                {step.order.payment_url && (
                  <a
                    href={step.order.payment_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={primaryButton}
                  >
                    Finish paying on Chowdeck
                  </a>
                )}
                <p className="text-text-2 text-xs">We only call it paid once Chowdeck says so.</p>
              </>
            )}
            {step.order.payment === 'failed' && (
              <p className="text-lg font-semibold">
                The payment didn’t go through, so nothing was ordered.
              </p>
            )}
            <button type="button" onClick={onClose} className={secondaryButton}>
              Back to the film
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

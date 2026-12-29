'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { primaryButton } from '@/components/auth/forms'
import { SignInGate } from '@/components/social/SignInGate'
import { ErrorState } from '@/components/ui/States'
import { CHANNEL_LABELS, billingApi, naira } from '@/lib/api/billing'
import { API_MODE } from '@/lib/api/client'
import type { BillingMe, BillingOffers, PremiumInterval } from '@/lib/api/types'

import { useCheckout } from './checkout'

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

function Plans({ offers, me }: { offers: BillingOffers; me: BillingMe }) {
  const [interval, setInterval] = useState<PremiumInterval>('monthly')
  const [renew, setRenew] = useState(true)
  const { start, busy, error } = useCheckout('/settings#membership')
  const sub = me.subscription
  const renewing = sub?.renews && sub.status === 'active'
  const monthly = offers.premium.find((p) => p.interval === 'monthly')
  const yearly = offers.premium.find((p) => p.interval === 'yearly')
  const saving =
    monthly && yearly ? Math.round(100 - (yearly.price_kobo / (monthly.price_kobo * 12)) * 100) : 0
  const chosen = offers.premium.find((p) => p.interval === interval)

  if (renewing && sub) {
    return (
      <div className="bg-surface rounded-3xl p-6" data-testid="premium-active">
        <p className="text-gold-text text-sm font-semibold tracking-wide uppercase">
          You have Premium
        </p>
        <p className="mt-2">
          It renews on {date(sub.current_period_end)} at {naira(sub.price_kobo)}. Cancel any time in{' '}
          <Link href="/settings#membership" className="underline underline-offset-4">
            Settings
          </Link>
          .
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      {sub && (
        <p className="bg-surface rounded-2xl p-4 text-sm" data-testid="premium-until">
          Premium until {date(sub.current_period_end)}. Buying more adds to that date.
        </p>
      )}
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">Choose a plan</legend>
        {offers.premium.map((p) => (
          <label
            key={p.interval}
            className={`bg-surface flex cursor-pointer flex-col gap-1 rounded-3xl border-2 p-5 ${
              interval === p.interval ? 'border-[var(--accent)]' : 'border-transparent'
            }`}
          >
            <input
              type="radio"
              name="interval"
              value={p.interval}
              checked={interval === p.interval}
              onChange={() => setInterval(p.interval)}
              className="sr-only"
            />
            <span className="font-semibold">{p.interval === 'monthly' ? 'Monthly' : 'Yearly'}</span>
            <span className="font-display text-3xl font-extrabold">{naira(p.price_kobo)}</span>
            <span className="text-text-2 text-sm">
              per {p.interval === 'monthly' ? 'month' : 'year'}, VAT included
              {p.interval === 'yearly' && saving > 0 ? ` · save ${saving}%` : ''}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 font-semibold">How to pay</legend>
        <label className="flex items-start gap-3">
          <input
            type="radio"
            name="renew"
            checked={renew}
            onChange={() => setRenew(true)}
            className="mt-1 size-5 accent-[var(--accent)]"
          />
          <span>
            <span className="font-medium">Card, renewing automatically</span>
            <span className="text-text-2 block text-sm">
              Cancel any time; you keep Premium to the end of the period you paid for.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3">
          <input
            type="radio"
            name="renew"
            checked={!renew}
            onChange={() => setRenew(false)}
            className="mt-1 size-5 accent-[var(--accent)]"
          />
          <span>
            <span className="font-medium">
              One {interval === 'monthly' ? 'month' : 'year'}, no renewal
            </span>
            <span className="text-text-2 block text-sm">
              Pay by {offers.one_period_channels.map((c) => CHANNEL_LABELS[c] ?? c).join(', ')}.
            </span>
          </span>
        </label>
      </fieldset>
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
      <button
        type="button"
        className={`${primaryButton} sm:w-auto sm:self-start`}
        disabled={busy || !chosen}
        onClick={() =>
          void start({ item: interval === 'monthly' ? 'premium_monthly' : 'premium_yearly', renew })
        }
      >
        {busy ? 'Opening checkout…' : `Continue to pay ${chosen ? naira(chosen.price_kobo) : ''}`}
      </button>
      <p className="text-muted text-xs">
        Prices include VAT at {offers.vat_rate_pct}%. Payments are handled by Paystack; we never see
        your card. If a renewal fails, Premium keeps working for {offers.grace_days} days while it
        is retried.
        {API_MODE === 'mock' ? ' Preview: no money moves.' : ''}
      </p>
    </div>
  )
}

/** Premium (D-109): no ads, HD up to 1080p, downloads when they arrive. */
export function PremiumView() {
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; offers: BillingOffers }
  >({ status: 'loading' })
  const [me, setMe] = useState<BillingMe | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    billingApi.offers().then(
      (offers) => live && setState({ status: 'ready', offers }),
      () => live && setState({ status: 'error' }),
    )
    billingApi.me().then(
      (m) => live && setMe(m),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [attempt])

  return (
    <div className="page-gutter mx-auto flex max-w-3xl flex-col gap-8 pt-(--nav-height) pb-16">
      <header className="flex flex-col gap-3 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Afterglow Premium</h1>
        {state.status === 'ready' && (
          <ul className="flex flex-wrap gap-2" aria-label="What Premium gives you">
            {state.offers.benefits.map((b) => (
              <li
                key={b}
                className="border-gold text-gold-text rounded-full border px-3 py-1 text-sm"
              >
                {b}
              </li>
            ))}
          </ul>
        )}
        <p className="text-text-2">
          Free plays up to {state.status === 'ready' ? `${state.offers.free_max_height}p` : '720p'}{' '}
          with a short house ad before some films. Premieres are separate: a ticket unlocks each
          one.
        </p>
      </header>
      {state.status === 'loading' && (
        <div aria-busy="true" className="bg-surface-2 h-72 animate-pulse rounded-3xl" />
      )}
      {state.status === 'error' && (
        <ErrorState
          title="We could not load the plans"
          onRetry={() => {
            setState({ status: 'loading' })
            setAttempt((n) => n + 1)
          }}
        />
      )}
      {state.status === 'ready' &&
        (state.offers.available ? (
          <SignInGate
            next="/premium"
            title="Sign in to get Premium"
            description="Premium belongs to your account, on every device."
          >
            {me ? (
              <Plans offers={state.offers} me={me} />
            ) : (
              <div aria-busy="true" className="bg-surface-2 h-72 animate-pulse rounded-3xl" />
            )}
          </SignInGate>
        ) : (
          <p className="bg-surface rounded-2xl p-5">
            Payments are not open yet. Everything free stays free meanwhile.
          </p>
        ))}
    </div>
  )
}

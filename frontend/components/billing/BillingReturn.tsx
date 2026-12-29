'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { CHANNEL_LABELS, billingApi, naira } from '@/lib/api/billing'
import { API_MODE, ApiError } from '@/lib/api/client'
import type { BillingPayment } from '@/lib/api/types'

import { BACK_KEY } from './checkout'

type State =
  | { status: 'preview' }
  | { status: 'checking' }
  | { status: 'done'; payment: BillingPayment }
  | { status: 'error'; message: string }

function backHref(): string {
  try {
    const v = sessionStorage.getItem(BACK_KEY)
    // Only our own pages.
    if (v && v.startsWith('/') && !v.startsWith('//')) return v
  } catch {
    // No storage: Home.
  }
  return '/home'
}

/**
 * Back from Paystack (D-107). The page sends the reference alone; the API asks Paystack what
 * happened and fulfils the purchase once, whichever of this page and the webhook comes first.
 */
export function BillingReturn() {
  const params = useSearchParams()
  const reference = params.get('reference') ?? params.get('trxref') ?? ''
  // The preview's stand-in for Paystack's page; a live build never shows it.
  const preview = API_MODE === 'mock' && params.get('preview') === '1'
  const [state, setState] = useState<State>(
    preview ? { status: 'preview' } : { status: 'checking' },
  )
  const [channel, setChannel] = useState('card')
  const [attempt, setAttempt] = useState(0)

  const verify = (answer?: { outcome: 'success' | 'failed'; channel: string }) =>
    billingApi.verify(reference, answer).then(
      (payment) => setState({ status: 'done', payment }),
      (err: unknown) =>
        setState({
          status: 'error',
          message:
            err instanceof ApiError ? err.message : 'We could not check the payment. Try again.',
        }),
    )
  const check = (answer?: { outcome: 'success' | 'failed'; channel: string }) => {
    setState({ status: 'checking' })
    void verify(answer)
  }

  useEffect(() => {
    if (preview || !reference) return
    void verify()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per reference and retry
  }, [reference, preview, attempt])

  return (
    <div className="page-gutter mx-auto flex max-w-xl flex-col gap-6 pt-(--nav-height) pb-16">
      <h1 className="font-display pt-6 text-3xl font-extrabold">Payment</h1>
      {!reference ? (
        <p role="alert">This link has no payment in it. Start again from the page you were on.</p>
      ) : state.status === 'preview' ? (
        <div
          className="bg-surface flex flex-col gap-4 rounded-3xl p-6"
          data-testid="preview-checkout"
        >
          <p className="text-gold-text text-sm font-semibold uppercase">Preview checkout</p>
          <p>No money moves here. In the real app this is Paystack’s secure page.</p>
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-2 font-medium">Pay by</legend>
            {Object.entries(CHANNEL_LABELS).map(([c, label]) => (
              <label key={c} className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="channel"
                  checked={channel === c}
                  onChange={() => setChannel(c)}
                  className="size-5 accent-[var(--accent)]"
                />
                {label}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              className={`${primaryButton} sm:w-auto`}
              onClick={() => check({ outcome: 'success', channel })}
            >
              Pay
            </button>
            <button
              type="button"
              className={`${secondaryButton} sm:w-auto`}
              onClick={() => check({ outcome: 'failed', channel })}
            >
              Decline
            </button>
          </div>
        </div>
      ) : state.status === 'checking' ? (
        <p role="status" aria-busy="true" className="bg-surface rounded-2xl p-5">
          Checking your payment with Paystack…
        </p>
      ) : state.status === 'error' ? (
        <div role="alert" className="bg-surface flex flex-col gap-4 rounded-2xl p-5">
          <p>{state.message}</p>
          <button
            type="button"
            className={`${primaryButton} sm:w-auto`}
            onClick={() => {
              setState({ status: 'checking' })
              setAttempt((n) => n + 1)
            }}
          >
            Check again
          </button>
        </div>
      ) : state.payment.status === 'success' ? (
        <div
          className="bg-surface flex flex-col gap-3 rounded-3xl p-6"
          data-testid="payment-success"
        >
          <p className="text-xl font-semibold">Payment received</p>
          <p>
            {state.payment.item}: {naira(state.payment.amount_kobo)}, including{' '}
            {naira(state.payment.vat_kobo)} VAT. A receipt is on its way to your email.
          </p>
          <Link href={backHref()} className={`${primaryButton} sm:w-auto sm:self-start`}>
            Continue
          </Link>
        </div>
      ) : state.payment.status === 'pending' ? (
        <div
          className="bg-surface flex flex-col gap-4 rounded-2xl p-5"
          data-testid="payment-pending"
        >
          <p>
            Paystack hasn’t confirmed this payment yet. Bank transfers can take a few minutes; we
            add what you bought as soon as it arrives, and email you.
          </p>
          <button
            type="button"
            className={`${secondaryButton} sm:w-auto`}
            onClick={() => {
              setState({ status: 'checking' })
              setAttempt((n) => n + 1)
            }}
          >
            Check again
          </button>
        </div>
      ) : (
        <div
          className="bg-surface flex flex-col gap-4 rounded-2xl p-5"
          data-testid="payment-failed"
        >
          <p>The payment did not go through, and nothing was charged for it.</p>
          <Link href={backHref()} className={`${secondaryButton} sm:w-auto sm:self-start`}>
            Back
          </Link>
        </div>
      )}
    </div>
  )
}

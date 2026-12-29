'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { Section } from '@/components/settings/controls'
import { CHANNEL_LABELS, billingApi, naira } from '@/lib/api/billing'
import { ApiError } from '@/lib/api/client'
import type { BillingMe } from '@/lib/api/types'

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

const STATUS = {
  success: 'Paid',
  failed: 'Failed',
  abandoned: 'Not completed',
  pending: 'Waiting',
} as const

/** Settings → Membership (D-109): the plan, cancelling, premiere tickets and payments. */
export function MembershipSection() {
  const [me, setMe] = useState<BillingMe | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    billingApi.me().then(
      (m) => live && setMe(m),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [attempt])

  const cancel = async () => {
    setBusy(true)
    setNotice(null)
    try {
      await billingApi.cancel()
      setConfirm(false)
      setNotice('Done. Premium won’t renew; you keep it to the end of the period you paid for.')
      setAttempt((n) => n + 1)
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const sub = me?.subscription ?? null
  return (
    <Section id="membership" title="Membership">
      {failed ? (
        <div role="alert" className="bg-surface flex items-center justify-between rounded-2xl p-4">
          <p>We could not load your membership.</p>
          <button
            type="button"
            onClick={() => {
              setFailed(false)
              setAttempt((n) => n + 1)
            }}
            className="bg-accent min-h-11 rounded-full px-5 font-semibold"
          >
            Retry
          </button>
        </div>
      ) : !me ? (
        <div aria-busy="true" className="bg-surface-2 h-32 animate-pulse rounded-2xl" />
      ) : (
        <>
          <div className="bg-surface flex flex-col gap-3 rounded-2xl p-5" data-testid="membership">
            {me.premium && sub ? (
              <>
                <p className="font-semibold">
                  Premium · {sub.interval === 'monthly' ? 'monthly' : 'yearly'} ·{' '}
                  {naira(sub.price_kobo)}
                </p>
                <p className="text-text-2 text-sm">
                  {sub.status === 'past_due'
                    ? `Your last renewal didn’t go through. Paystack is retrying; Premium keeps working until ${date(sub.grace_until ?? sub.current_period_end)}.`
                    : sub.renews
                      ? `Renews on ${date(sub.current_period_end)}.`
                      : `Ends on ${date(sub.current_period_end)}; it won’t renew.`}
                </p>
                <p className="text-text-2 text-sm">No ads · up to {me.max_height}p</p>
                <div className="flex flex-col gap-3 sm:flex-row">
                  {!sub.renews && (
                    <Link href="/premium" className={`${primaryButton} sm:w-auto`}>
                      Add more time
                    </Link>
                  )}
                  {sub.renews &&
                    (confirm ? (
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <p className="text-sm">Stop renewing? You keep Premium until then.</p>
                        <button
                          type="button"
                          className={`${secondaryButton} sm:w-auto`}
                          disabled={busy}
                          onClick={() => void cancel()}
                        >
                          {busy ? 'Cancelling…' : 'Yes, cancel'}
                        </button>
                        <button
                          type="button"
                          className="min-h-11 px-3 text-sm underline underline-offset-4"
                          onClick={() => setConfirm(false)}
                        >
                          Keep Premium
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={`${secondaryButton} sm:w-auto`}
                        onClick={() => setConfirm(true)}
                      >
                        Cancel renewal
                      </button>
                    ))}
                </div>
              </>
            ) : (
              <>
                <p className="font-semibold">Free</p>
                <p className="text-text-2 text-sm">
                  Up to {me.max_height}p{me.ads ? ', with a short house ad before some films' : ''}.
                </p>
                <Link href="/premium" className={`${primaryButton} sm:w-auto sm:self-start`}>
                  See Premium
                </Link>
              </>
            )}
            {notice && (
              <p role="status" className="text-sm">
                {notice}
              </p>
            )}
          </div>

          {me.tickets.length > 0 && (
            <div>
              <h3 className="font-semibold">Premiere tickets</h3>
              <ul className="mt-2 flex flex-col gap-2">
                {me.tickets.map((t) => (
                  <li
                    key={`${t.title_slug}-${t.ends_at}`}
                    className="bg-surface flex items-center justify-between gap-3 rounded-2xl p-4"
                  >
                    <span>
                      <Link href={`/title/${t.title_slug}`} className="font-medium hover:underline">
                        {t.title}
                      </Link>
                      <span className="text-text-2 block text-sm">
                        {t.source === 'party' ? 'Party seat · ' : ''}until{' '}
                        {new Date(t.ends_at).toLocaleString(undefined, {
                          day: 'numeric',
                          month: 'short',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                    </span>
                    <Link
                      href={`/watch/${t.title_slug}`}
                      className="bg-accent inline-flex min-h-11 items-center rounded-full px-5 font-semibold"
                    >
                      Watch
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h3 className="font-semibold">Payments</h3>
            {me.payments.length === 0 ? (
              <p className="text-text-2 mt-1 text-sm">No payments yet.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2" aria-label="Payments">
                {me.payments.map((p) => (
                  <li
                    key={p.id}
                    className="bg-surface flex flex-wrap items-center justify-between gap-2 rounded-2xl p-4 text-sm"
                  >
                    <span>
                      <span className="font-medium">{p.item}</span>
                      <span className="text-text-2 block">
                        {date(p.paid_at ?? p.created_at)}
                        {p.channel ? ` · ${CHANNEL_LABELS[p.channel] ?? p.channel}` : ''} · ref{' '}
                        {p.reference}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="font-semibold">{naira(p.amount_kobo)}</span>
                      <span className="text-text-2 block">
                        {p.refund_state !== 'none'
                          ? `Refunded ${naira(p.refunded_kobo)}`
                          : STATUS[p.status]}
                        {p.status === 'success' ? ` · VAT ${naira(p.vat_kobo)}` : ''}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </Section>
  )
}

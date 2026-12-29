'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { billingApi, naira } from '@/lib/api/billing'
import type { PremiereAccess, TitleDetail } from '@/lib/api/types'
import { useSession } from '@/lib/session'

import { useCheckout } from './checkout'

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })

/**
 * A title in its premiere (D-112): when it opens, the ticket's price (VAT included) and how
 * long it lasts, and the way to buy one. The API decides who may play; this only shows it.
 */
export default function PremiereCta({ title }: { title: TitleDetail }) {
  const [access, setAccess] = useState<PremiereAccess | null>(null)
  const { info } = useSession()
  const { start, busy, error } = useCheckout(`/title/${title.slug}`)

  useEffect(() => {
    let live = true
    billingApi.premiereAccess(title.slug).then(
      (a) => live && setAccess(a),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [title.slug, info.user?.id])

  const p = access?.premiere
  if (!access || !p || p.state === 'over') return null
  return (
    <section
      aria-label="Premiere"
      data-testid="premiere"
      className="border-gold bg-surface flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <p className="text-gold-text text-sm font-semibold tracking-wide uppercase">Premiere</p>
        {p.state === 'upcoming' ? (
          <p>
            Opens <time dateTime={p.starts_at}>{when(p.starts_at)}</time>. Tickets{' '}
            {naira(p.price_kobo)}, VAT included.
          </p>
        ) : access.ticket ? (
          <p>
            Your ticket lasts until{' '}
            <time dateTime={access.ticket.ends_at}>{when(access.ticket.ends_at)}</time>.
          </p>
        ) : (
          <p>
            Watch now with a ticket: {naira(p.price_kobo)} (VAT {naira(p.vat_kobo)} included), for{' '}
            {p.access_hours} hours. Premium doesn’t include premieres.
          </p>
        )}
        {error && (
          <p role="alert" className="text-accent-text mt-1 text-sm">
            {error}
          </p>
        )}
      </div>
      {p.state === 'live' &&
        !access.ticket &&
        (access.can_buy ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void start({ item: 'ticket', title: title.slug })}
            className="bg-accent inline-flex min-h-12 shrink-0 items-center justify-center rounded-full px-6 font-semibold disabled:opacity-70"
          >
            {busy ? 'Opening checkout…' : `Get a ticket · ${naira(p.price_kobo)}`}
          </button>
        ) : !info.user ? (
          <Link
            href={`/login?next=${encodeURIComponent(`/title/${title.slug}`)}`}
            className="bg-accent inline-flex min-h-12 shrink-0 items-center justify-center rounded-full px-6 font-semibold"
          >
            Sign in to get a ticket
          </Link>
        ) : (
          <p className="text-text-2 text-sm">{access.reason ?? 'Tickets aren’t available here.'}</p>
        ))}
    </section>
  )
}

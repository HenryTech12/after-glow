'use client'

import { useEffect, useState } from 'react'

import { notifyApi } from '@/lib/api/notify'
import type { EmailQueueStatus } from '@/lib/api/types'

const LEVEL: Record<EmailQueueStatus['level'], string> = {
  ok: 'Within the daily allowance',
  near: 'Getting close: digests may wait for tomorrow',
  party_only: 'Digests held for tomorrow; party and account emails still go',
  security_only: 'Only account emails (sign-in, resets) are going out',
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/**
 * Today's email against Brevo's free daily allowance (D-143). Account emails are never held;
 * party emails have their own reserve; digests and the rest stop first.
 */
export default function EmailQueueCard() {
  const [s, setS] = useState<EmailQueueStatus | 'error' | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    notifyApi.studioEmail(ac.signal).then(setS, () => !ac.signal.aborted && setS('error'))
    return () => ac.abort()
  }, [])

  if (s === 'error') {
    return (
      <section className="bg-surface rounded-2xl p-4">
        <h2 className="font-semibold">Email today</h2>
        <p className="text-text-2 text-sm">We could not load today’s email numbers.</p>
      </section>
    )
  }
  if (!s) return <div aria-busy="true" className="bg-surface h-40 animate-pulse rounded-2xl" />

  const used = Math.min(100, (s.sent / s.cap) * 100)
  const warn = s.level !== 'ok'
  return (
    <section
      aria-labelledby="email-today"
      className="bg-surface flex flex-col gap-3 rounded-2xl p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="email-today" className="font-semibold">
          Email today
        </h2>
        <p className="text-text-2 text-sm">Resets at {time(s.resets_at)}</p>
      </div>
      <p>
        <span className="font-display text-3xl font-bold">{s.sent}</span>{' '}
        <span className="text-text-2">
          of {s.cap} sent ({s.percent}%)
        </span>
      </p>
      <div
        role="meter"
        aria-label="Emails sent today"
        aria-valuemin={0}
        aria-valuemax={s.cap}
        aria-valuenow={s.sent}
        className="bg-surface-2 h-2 overflow-hidden rounded-full"
      >
        <div
          className={`h-full rounded-full ${warn ? 'bg-gold' : 'bg-accent'}`}
          style={{ width: `${used}%` }}
        />
      </div>
      <p className={`text-sm font-medium ${warn ? 'text-gold-text' : 'text-text-2'}`}>
        {warn ? '⚠ ' : ''}
        {LEVEL[s.level]}
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-text-2">Room for digests</dt>
          <dd className="font-semibold">{s.bulk_left}</dd>
        </div>
        <div>
          <dt className="text-text-2">Room for party emails</dt>
          <dd className="font-semibold">{s.party_left}</dd>
        </div>
        <div>
          <dt className="text-text-2">Held for tomorrow</dt>
          <dd className="font-semibold">{s.held}</dd>
        </div>
        <div>
          <dt className="text-text-2">Waiting for the digest</dt>
          <dd className="font-semibold">
            {s.digest_people} people, {s.digest_items} items
          </dd>
        </div>
        <div>
          <dt className="text-text-2">Not sent: address stopped</dt>
          <dd className="font-semibold">{s.suppressed_today}</dd>
        </div>
        <div>
          <dt className="text-text-2">Warning from</dt>
          <dd className="font-semibold">{s.warn_percent}% of digest room</dd>
        </div>
      </dl>
    </section>
  )
}

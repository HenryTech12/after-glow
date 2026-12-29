'use client'

import { useState } from 'react'

import { billingApi, CHANNEL_LABELS, naira } from '@/lib/api/billing'
import type { StudioPayment, StudioPayments as Ledger } from '@/lib/api/types'

import {
  btn,
  can,
  errorText,
  Field,
  input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  useLoad,
  useRoles,
} from './kit'

const STATUS = [
  { value: '', label: 'All' },
  { value: 'success', label: 'Paid' },
  { value: 'pending', label: 'Waiting' },
  { value: 'failed', label: 'Failed' },
  { value: 'abandoned', label: 'Not completed' },
] as const
const PURPOSE = [
  { value: '', label: 'Everything' },
  { value: 'premium', label: 'Premium' },
  { value: 'premium_renewal', label: 'Renewals' },
  { value: 'ticket', label: 'Tickets' },
  { value: 'party_tickets', label: 'Party seats' },
] as const

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

/** Naira typed by an editor, to kobo; null if it isn't an amount. */
function toKobo(v: string): number | null {
  const n = Number(v.replace(/[,\s₦]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null
}

function RefundForm({ p, onDone }: { p: StudioPayment; onDone: () => void }) {
  const [amount, setAmount] = useState((p.refundable_kobo / 100).toFixed(2))
  const [reason, setReason] = useState('')
  const [endAccess, setEndAccess] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const kobo = toKobo(amount)
  const valid = kobo !== null && kobo <= p.refundable_kobo && reason.trim().length >= 3
  const submit = async () => {
    if (!valid || kobo === null) return
    setBusy(true)
    setError('')
    try {
      await billingApi.refund(p.id, {
        amount_kobo: kobo === p.refundable_kobo ? undefined : kobo,
        reason: reason.trim(),
        end_access: endAccess,
      })
      onDone()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  return (
    <form
      className="bg-surface-2 mt-3 flex flex-col gap-3 rounded-2xl p-4"
      aria-label={`Refund ${p.reference}`}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <Field
        label="Amount (₦)"
        hint={`Up to ${naira(p.refundable_kobo)}. VAT is refunded in proportion.`}
      >
        <input
          className={input}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field label="Reason" hint="Kept in the audit log and sent to the customer.">
        <textarea
          className={`${input} min-h-20 py-2`}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={endAccess}
          onChange={(e) => setEndAccess(e.target.checked)}
          className="size-5 accent-[var(--accent)]"
        />
        End what this payment bought (Premium time or the ticket)
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex gap-2">
        <button type="submit" className={primary} disabled={!valid || busy}>
          {busy ? 'Sending refund…' : `Refund ${kobo ? naira(kobo) : ''}`}
        </button>
      </div>
    </form>
  )
}

function Row({
  p,
  refunds,
  onChanged,
}: {
  p: StudioPayment
  refunds: boolean
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState(false)
  return (
    <li className="bg-surface rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 text-sm">
          <p className="font-semibold">{p.item}</p>
          <p className="text-text-2">
            {p.account ?? 'Deleted account'}
            {p.email ? ` · ${p.email}` : ''}
          </p>
          <p className="text-muted">
            {when(p.paid_at ?? p.created_at)} · {p.reference}
            {p.channel ? ` · ${CHANNEL_LABELS[p.channel] ?? p.channel}` : ''}
          </p>
        </div>
        <div className="text-right text-sm">
          <p className="font-semibold">{naira(p.amount_kobo)}</p>
          <p className="text-text-2">
            VAT {naira(p.vat_kobo)} at {p.vat_rate_pct}% · {p.status}
          </p>
          {p.refunded_kobo > 0 && (
            <p className="text-gold-text">Refunded {naira(p.refunded_kobo)}</p>
          )}
        </div>
      </div>
      {p.refunds.length > 0 && (
        <ul className="text-text-2 mt-2 text-xs">
          {p.refunds.map((r) => (
            <li key={r.id}>
              {when(r.created_at)}: {naira(r.amount_kobo)} {r.status} · “{r.reason}”
              {r.end_access ? ' · access ended' : ''}
            </li>
          ))}
        </ul>
      )}
      {done && (
        <Notice kind="ok">Refund sent. Paystack confirms it, usually within minutes.</Notice>
      )}
      {refunds && p.status === 'success' && p.refundable_kobo > 0 && !done && (
        <>
          <button
            type="button"
            className={`${btn} mt-3`}
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {open ? 'Close' : 'Refund'}
          </button>
          {open && (
            <RefundForm
              p={p}
              onDone={() => {
                setOpen(false)
                setDone(true)
                onChanged()
              }}
            />
          )}
        </>
      )}
    </li>
  )
}

/** Studio → Payments (D-113): every payment, with refunds for editors. */
export function StudioPayments() {
  const roles = useRoles()
  const [status, setStatus] = useState('')
  const [purpose, setPurpose] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [more, setMore] = useState<StudioPayment[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [moreError, setMoreError] = useState('')
  const key = `${status}|${purpose}|${search}`
  const ledger = useLoad<Ledger>(() => {
    setMore([])
    setCursor(null)
    return billingApi.payments({
      status: status || undefined,
      purpose: purpose || undefined,
      q: search || undefined,
    })
  }, key)
  const next = cursor ?? ledger.data?.next_cursor ?? null
  const loadMore = async () => {
    if (!next) return
    setMoreError('')
    try {
      const page = await billingApi.payments({
        status: status || undefined,
        purpose: purpose || undefined,
        q: search || undefined,
        cursor: next,
      })
      setMore((m) => [...m, ...page.items])
      setCursor(page.next_cursor ?? '')
    } catch (err) {
      setMoreError(errorText(err))
    }
  }
  const items = [...(ledger.data?.items ?? []), ...more]
  const t = ledger.data?.totals
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Payments"
        description="Every payment through Paystack, verified on the server. These records feed the producers’ revenue pool."
      />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Status">
          <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="What">
          <select className={input} value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            {PURPOSE.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <form
          role="search"
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            setSearch(q.trim())
          }}
        >
          <Field label="Reference or email">
            <input className={input} value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
          <button type="submit" className={btn}>
            Search
          </button>
        </form>
      </div>
      {t && (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Totals for this view">
          {(
            [
              ['Gross', t.gross_kobo],
              ['VAT', t.vat_kobo],
              ['Net of VAT', t.net_kobo],
              ['Refunded', t.refunded_kobo],
            ] as const
          ).map(([label, v]) => (
            <div key={label} className="bg-surface rounded-2xl p-3">
              <dt className="text-text-2 text-xs">{label}</dt>
              <dd className="font-semibold">{naira(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {ledger.error ? (
        <LoadError message={ledger.error} onRetry={ledger.reload} />
      ) : !ledger.data ? (
        <Loading label="Loading payments" />
      ) : items.length === 0 ? (
        <p className="bg-surface rounded-2xl p-5">No payments match.</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Payments">
          {items.map((p) => (
            <Row key={p.id} p={p} refunds={can(roles, 'editor')} onChanged={ledger.reload} />
          ))}
        </ul>
      )}
      {moreError && <Notice kind="error">{moreError}</Notice>}
      {next ? (
        <button type="button" className={`${btn} self-start`} onClick={() => void loadMore()}>
          Load more
        </button>
      ) : null}
    </div>
  )
}

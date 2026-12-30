'use client'

import { useState } from 'react'

import { naira } from '@/lib/api/billing'
import {
  FLAG_REASON,
  lastMonth,
  LINE_STATUS,
  monthName,
  payoutsApi,
  TRANSFER_STATUS,
} from '@/lib/api/payouts'
import type { PayoutLine, PayoutRun, PayoutRunDetail, WatchFlag } from '@/lib/api/types'

import { btn, errorText, Field, input, LoadError, Loading, Notice, primary, useLoad } from './kit'
import { DownloadButton, when } from './payoutKit'

const minutes = (n: number) => `${n.toLocaleString('en-NG', { maximumFractionDigits: 1 })} min`
const hours = (sec: number) =>
  `${(sec / 3600).toLocaleString('en-NG', { maximumFractionDigits: 0 })} h`

function Figures({ run }: { run: PayoutRunDetail }) {
  const f = run.figures
  const rows: [string, string][] = [
    ['Premium, net of VAT', naira(f.subscriptions_kobo)],
    ['Sponsor and ad revenue, net of VAT', naira(f.ads_kobo)],
    ['Refunds this month', `− ${naira(f.refunds_kobo)}`],
    ['Paystack fees', `− ${naira(f.subscription_fees_kobo)}`],
    ...(f.carried_in_kobo
      ? ([['Shortfall from last month', naira(f.carried_in_kobo)]] as [string, string][])
      : []),
    ['Pool to split', naira(f.pool_kobo)],
    ['Qualified watch time', hours(f.qualified_seconds)],
    ['Left out as suspicious', hours(f.excluded_seconds)],
    ['Titles without a producer licence', hours(f.platform_seconds)],
  ]
  return (
    <dl
      className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2"
      aria-label="The month’s pool"
    >
      {rows.map(([k, v]) => (
        <div key={k} className="border-border flex justify-between gap-3 border-b py-1">
          <dt className="text-text-2">{k}</dt>
          <dd className="font-medium">{v}</dd>
        </div>
      ))}
      {f.carried_out_kobo < 0 && (
        <p className="text-gold-text col-span-full mt-1">
          Refunds exceeded revenue: {naira(-f.carried_out_kobo)} is taken from next month’s pool.
        </p>
      )}
    </dl>
  )
}

function Line({ line, approved }: { line: PayoutLine; approved: boolean }) {
  const [open, setOpen] = useState(false)
  const t = line.transfers.at(-1)
  return (
    <li className="bg-surface rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
        <div className="min-w-0">
          <p className="font-semibold">{line.licensor}</p>
          <p className="text-text-2">
            {line.producer_name} · {line.producer_email}
          </p>
          <p className="text-text-2">
            {line.bank_name
              ? `${line.bank_name} ···· ${line.account_last4} · ${line.account_name}`
              : 'No bank account'}
          </p>
          {line.name_differs && (
            <p className="text-gold-text">
              The bank’s name for this account differs from the licensor’s. Check it before you
              approve.
            </p>
          )}
        </div>
        <div className="text-right">
          <p className="font-semibold">{naira(line.payable_kobo)}</p>
          <p className="text-text-2">{LINE_STATUS[line.status]}</p>
          {t && (
            <p className={t.status === 'failed' ? 'text-accent-text' : 'text-text-2'}>
              {TRANSFER_STATUS[t.status]}
              {t.attempt > 1 ? ` (attempt ${t.attempt})` : ''}
            </p>
          )}
        </div>
      </div>
      <dl className="text-text-2 mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <div>
          <dt className="inline">Share </dt>
          <dd className="inline">{naira(line.earnings_kobo)}</dd>
        </div>
        <div>
          <dt className="inline">Withheld </dt>
          <dd className="inline">{naira(line.withholding_kobo)}</dd>
        </div>
        <div>
          <dt className="inline">Reserve </dt>
          <dd className="inline">{naira(line.reserve_kobo)}</dd>
        </div>
        <div>
          <dt className="inline">Brought forward </dt>
          <dd className="inline">{naira(line.carried_kobo)}</dd>
        </div>
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Hide titles' : `Titles (${line.earnings.length})`}
        </button>
        <DownloadButton label="Statement PDF" fetch={() => payoutsApi.statement(line.id, 'pdf')} />
        {approved && (
          <DownloadButton
            label="Statement CSV"
            fetch={() => payoutsApi.statement(line.id, 'csv')}
          />
        )}
      </div>
      {open && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-xs">
            <thead className="text-text-2">
              <tr>
                <th className="py-1 font-medium">Title</th>
                <th className="py-1 font-medium">Source</th>
                <th className="py-1 text-right font-medium">Views</th>
                <th className="py-1 text-right font-medium">Minutes</th>
                <th className="py-1 text-right font-medium">Excluded</th>
                <th className="py-1 text-right font-medium">Gross</th>
                <th className="py-1 text-right font-medium">Fees</th>
                <th className="py-1 text-right font-medium">Share</th>
              </tr>
            </thead>
            <tbody>
              {line.earnings.map((e) => (
                <tr key={`${e.title_id}-${e.kind}`} className="border-border border-t">
                  <td className="py-1">{e.title_name}</td>
                  <td className="py-1">{e.kind === 'pool' ? 'Pool' : 'Premiere'}</td>
                  <td className="py-1 text-right">{e.views}</td>
                  <td className="py-1 text-right">{minutes(e.qualified_minutes)}</td>
                  <td className="py-1 text-right">{minutes(e.excluded_minutes)}</td>
                  <td className="py-1 text-right">{naira(e.gross_kobo)}</td>
                  <td className="py-1 text-right">{naira(e.fees_kobo)}</td>
                  <td className="py-1 text-right">
                    {naira(e.share_kobo)} ({e.share_bp / 100}%)
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  )
}

function RunView({
  id,
  onChanged,
  onDiscarded,
}: {
  id: string
  onChanged: () => void
  onDiscarded: () => void
}) {
  const run = useLoad(() => payoutsApi.run(id), `run-${id}`)
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  if (run.error) return <LoadError message={run.error} onRetry={run.reload} />
  if (!run.data) return <Loading label="Loading the run" />
  const r = run.data
  const draft = r.status === 'draft'
  const act = async (fn: () => Promise<PayoutRunDetail | void>, message: string) => {
    setBusy(true)
    setError('')
    try {
      const out = await fn()
      if (out) run.set(out)
      setDone(message)
      onChanged()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label={`Payout run ${monthName(r.month)}`} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-bold">
          {monthName(r.month)} {draft ? '(draft)' : ''}
        </h3>
        <p className="text-text-2 text-sm">
          Prepared by {r.prepared_by ?? 'an admin'} {when(r.prepared_at)}
          {r.approved_at
            ? ` · approved by ${r.approved_by ?? 'an admin'} ${when(r.approved_at)}`
            : ''}
        </p>
      </div>
      <Figures run={r} />
      <p className="text-text-2 text-sm">
        Withholding {r.figures.withholding_pct}% · reserve {r.figures.reserve_pct}% for{' '}
        {r.figures.reserve_days} days · smallest payout {naira(r.figures.minimum_kobo)}
      </p>
      {r.lines.length === 0 ? (
        <p className="bg-surface rounded-2xl p-4 text-sm">
          No producer earned anything this month.
        </p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Producers">
          {r.lines.map((l) => (
            <Line key={l.id} line={l} approved={!draft} />
          ))}
        </ul>
      )}
      {done && <Notice kind="ok">{done}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {draft && (
        <div className="bg-surface-2 flex flex-col gap-3 rounded-2xl p-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(e) => setReviewed(e.target.checked)}
              className="size-5 accent-[var(--accent)]"
            />
            I’ve checked every line, including any account whose bank name differs.
          </label>
          <p className="text-text-2 text-xs">Review code {r.digest.slice(0, 12)}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={!reviewed || busy}
              onClick={() =>
                void act(
                  () => payoutsApi.approve(r.id, r.digest),
                  'Approved. Transfers are on their way; each one is sent once.',
                )
              }
            >
              Approve and pay {naira(r.total_payable_kobo)} to {r.paying}{' '}
              {r.paying === 1 ? 'producer' : 'producers'}
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError('')
                payoutsApi.discard(r.id).then(onDiscarded, (err: unknown) => {
                  setError(errorText(err))
                  setBusy(false)
                })
              }}
            >
              Discard draft
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function Runs() {
  const runs = useLoad(() => payoutsApi.runs(), 'payout-runs')
  const [month, setMonth] = useState(lastMonth())
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const prepare = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const r = await payoutsApi.prepare(month)
      setOpen(r.id)
      runs.reload()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Prepare a payout run"
        onSubmit={(e) => {
          e.preventDefault()
          void prepare()
        }}
      >
        <Field label="Month" hint="Months are paid in order, once they have ended (Lagos time).">
          <input
            className={input}
            type="month"
            value={month}
            max={lastMonth()}
            onChange={(e) => setMonth(e.target.value)}
          />
        </Field>
        <button type="submit" className={primary} disabled={busy || !month}>
          {busy ? 'Working it out…' : 'Prepare draft'}
        </button>
        <DownloadButton label="Accountant export (CSV)" fetch={() => payoutsApi.exportAll()} />
      </form>
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="ok">{notice}</Notice>}
      {runs.error ? (
        <LoadError message={runs.error} onRetry={runs.reload} />
      ) : !runs.data ? (
        <Loading label="Loading runs" />
      ) : runs.data.length === 0 ? (
        <p className="bg-surface rounded-2xl p-4 text-sm">No payout runs yet.</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Payout runs">
          {runs.data.map((r: PayoutRun) => (
            <li key={r.id}>
              <button
                type="button"
                aria-expanded={open === r.id}
                onClick={() => setOpen(open === r.id ? null : r.id)}
                className="bg-surface hover:bg-surface-2 flex w-full flex-wrap items-center justify-between gap-2 rounded-2xl p-4 text-left text-sm"
              >
                <span className="font-semibold">{monthName(r.month)}</span>
                <span className="text-text-2">
                  {r.status === 'draft' ? 'Draft, waiting for approval' : 'Approved'} ·{' '}
                  {naira(r.total_payable_kobo)} to {r.paying}
                </span>
              </button>
              {open === r.id && (
                <div className="mt-3">
                  <RunView
                    id={r.id}
                    onChanged={runs.reload}
                    onDiscarded={() => {
                      setOpen(null)
                      setNotice('Draft discarded.')
                      runs.reload()
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function AdRevenuePanel() {
  const list = useLoad(() => payoutsApi.adRevenue(), 'ad-revenue')
  const [month, setMonth] = useState(lastMonth())
  const [sponsor, setSponsor] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const value = Number(amount.replace(/[,\s₦]/g, ''))
  const add = async () => {
    setError('')
    try {
      await payoutsApi.addAdRevenue({ month, sponsor: sponsor.trim(), amount_ngn: value, note })
      setSponsor('')
      setAmount('')
      setNote('')
      list.reload()
    } catch (err) {
      setError(errorText(err))
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <form
        aria-label="Record ad revenue"
        className="bg-surface-2 grid gap-3 rounded-2xl p-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <Field label="Month earned">
          <input
            className={input}
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </Field>
        <Field label="Sponsor">
          <input className={input} value={sponsor} onChange={(e) => setSponsor(e.target.value)} />
        </Field>
        <Field label="Amount received (₦)" hint="VAT included; the pool gets it net of VAT.">
          <input
            className={input}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Note">
          <input
            className={input}
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <div className="sm:col-span-2">
          <button
            type="submit"
            className={primary}
            disabled={sponsor.trim().length < 2 || !(value > 0)}
          >
            Add to the pool
          </button>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
      {list.error ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Loading label="Loading ad revenue" />
      ) : list.data.length === 0 ? (
        <p className="bg-surface rounded-2xl p-4 text-sm">No ad revenue recorded.</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Ad revenue">
          {list.data.map((a) => (
            <li
              key={a.id}
              className="bg-surface flex flex-wrap items-center justify-between gap-2 rounded-2xl p-3 text-sm"
            >
              <span>
                <strong>{monthName(a.month)}</strong> · {a.sponsor}
                {a.note ? ` · ${a.note}` : ''}
              </span>
              <span className="flex items-center gap-3">
                <span className="text-text-2">
                  {naira(a.amount_kobo)} ({naira(a.net_kobo)} net)
                </span>
                <button
                  type="button"
                  className={btn}
                  onClick={() =>
                    void payoutsApi
                      .removeAdRevenue(a.id)
                      .then(list.reload, (err: unknown) => setError(errorText(err)))
                  }
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FlagRow({ f, onChanged }: { f: WatchFlag; onChanged: () => void }) {
  const [note, setNote] = useState('')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  return (
    <li className="bg-surface rounded-2xl p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{FLAG_REASON[f.reason]}</p>
          <p className="text-text-2">
            {f.title_id} · {minutes(f.credited_minutes)} · {f.device}
            {f.qualified_at ? ` · ${when(f.qualified_at)}` : ''}
          </p>
          <p className="text-muted text-xs">Viewing {f.session_id}</p>
          {f.note && <p className="text-text-2">“{f.note}”</p>}
        </div>
        {f.cleared_at ? (
          <p className="text-gold-text">Cleared: {f.clear_note}</p>
        ) : (
          <button
            type="button"
            className={btn}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            It’s genuine
          </button>
        )}
      </div>
      {open && !f.cleared_at && (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            payoutsApi
              .clearFlag(f.session_id, f.reason, note.trim())
              .then(onChanged, (err: unknown) => setError(errorText(err)))
          }}
        >
          <Field label="Why it counts" hint="Kept in the audit log. It counts from the next draft.">
            <input className={input} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <button type="submit" className={primary} disabled={note.trim().length < 3}>
            Clear flag
          </button>
          {error && <Notice kind="error">{error}</Notice>}
        </form>
      )}
    </li>
  )
}

function FlagsPanel() {
  const [month, setMonth] = useState(lastMonth())
  const flags = useLoad(() => payoutsApi.flags(month), `flags-${month}`)
  const [session, setSession] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-2 max-w-3xl text-sm">
        Preparing a draft checks the month’s viewing: blocked accounts, automated browsers, more
        than a day’s worth of hours, the same title over and over, and many accounts on one network.
        Flagged minutes stay out of the pool and show on statements as excluded.
      </p>
      <Field label="Month">
        <input
          className={`${input} max-w-xs`}
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        />
      </Field>
      {flags.error ? (
        <LoadError message={flags.error} onRetry={flags.reload} />
      ) : !flags.data ? (
        <Loading label="Loading flags" />
      ) : flags.data.length === 0 ? (
        <p className="bg-surface rounded-2xl p-4 text-sm">
          Nothing flagged for {monthName(`${month}-01`)}. Flags appear once a draft is prepared.
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Flagged viewing">
          {flags.data.map((f) => (
            <FlagRow key={`${f.session_id}-${f.reason}`} f={f} onChanged={flags.reload} />
          ))}
        </ul>
      )}
      <form
        aria-label="Flag a viewing"
        className="bg-surface-2 flex flex-wrap items-end gap-3 rounded-2xl p-4"
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          payoutsApi.flag(session.trim(), note.trim()).then(
            () => {
              setSession('')
              setNote('')
              flags.reload()
            },
            (err: unknown) => setError(errorText(err)),
          )
        }}
      >
        <Field label="Viewing id">
          <input className={input} value={session} onChange={(e) => setSession(e.target.value)} />
        </Field>
        <Field label="Why">
          <input className={input} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <button
          type="submit"
          className={btn}
          disabled={session.trim().length < 8 || note.trim().length < 3}
        >
          Flag it
        </button>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
    </div>
  )
}

function BlocklistPanel() {
  const list = useLoad(() => payoutsApi.blocklist(), 'payout-blocklist')
  const [user, setUser] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-2 max-w-3xl text-sm">
        Viewing by these accounts never counts towards payouts. They can still watch.
      </p>
      <form
        aria-label="Block an account from payouts"
        className="bg-surface-2 flex flex-wrap items-end gap-3 rounded-2xl p-4"
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          payoutsApi.block(user.trim(), reason.trim()).then(
            () => {
              setUser('')
              setReason('')
              list.reload()
            },
            (err: unknown) => setError(errorText(err)),
          )
        }}
      >
        <Field label="Account id" hint="From Users and roles.">
          <input className={input} value={user} onChange={(e) => setUser(e.target.value)} />
        </Field>
        <Field label="Reason">
          <input className={input} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <button
          type="submit"
          className={btn}
          disabled={user.trim().length !== 36 || reason.trim().length < 3}
        >
          Block
        </button>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
      {list.error ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Loading label="Loading the blocklist" />
      ) : list.data.length === 0 ? (
        <p className="bg-surface rounded-2xl p-4 text-sm">No accounts are blocked from payouts.</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Blocked accounts">
          {list.data.map((b) => (
            <li
              key={b.user_id}
              className="bg-surface flex flex-wrap items-center justify-between gap-2 rounded-2xl p-3 text-sm"
            >
              <span>
                <strong>{b.display_name}</strong> · {b.reason} · {when(b.created_at)}
              </span>
              <button
                type="button"
                className={btn}
                onClick={() =>
                  void payoutsApi
                    .unblock(b.user_id)
                    .then(list.reload, (err: unknown) => setError(errorText(err)))
                }
              >
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const TABS = [
  { id: 'runs', label: 'Monthly runs' },
  { id: 'ads', label: 'Ad revenue' },
  { id: 'flags', label: 'Suspicious viewing' },
  { id: 'blocklist', label: 'Blocklist' },
] as const

export function PayoutAdmin() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('runs')
  return (
    <section aria-labelledby="payout-admin" className="flex flex-col gap-4">
      <h2 id="payout-admin" className="font-display text-xl font-bold">
        Producer payouts
      </h2>
      <div role="tablist" aria-label="Payout tools" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={tab === t.id ? primary : btn}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'runs' && <Runs />}
        {tab === 'ads' && <AdRevenuePanel />}
        {tab === 'flags' && <FlagsPanel />}
        {tab === 'blocklist' && <BlocklistPanel />}
      </div>
    </section>
  )
}

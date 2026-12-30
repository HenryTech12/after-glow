'use client'

import { useState } from 'react'

import { protectionApi } from '@/lib/api/protection'
import { studioApi } from '@/lib/api/studio'
import type {
  Appeal,
  MonitorHit,
  PiracyPlatform,
  TakedownDetail,
  TakedownNotice,
  TakedownStatus,
  TraceAccount,
  TraceResult,
} from '@/lib/api/types'

import {
  btn,
  errorText,
  Field,
  input,
  isStaff,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  useLoad,
  useRoles,
} from './kit'

// Producer trust (P4, D-122 to D-127): leak trace (admins), the takedown queue (staff work it;
// producers follow their own titles' cases and ask for takedowns) and the daily YouTube search.

export const PLATFORM_LABEL: Record<PiracyPlatform, string> = {
  youtube: 'YouTube',
  telegram: 'Telegram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  website: 'Website',
}
export const CASE_LABEL: Record<TakedownStatus, string> = {
  new: 'New',
  reviewing: 'Reviewing',
  notice_sent: 'Notice sent',
  removed: 'Removed',
  rejected: 'Rejected by platform',
  dismissed: 'Dismissed',
}
const SOURCE_LABEL = {
  viewer: 'Viewer report',
  producer: 'Producer request',
  monitor: 'YouTube search',
  staff: 'Staff',
} as const
const EVENT_LABEL = {
  opened: 'Case opened',
  reported: 'Reported by a viewer',
  status: 'Status',
  note: 'Note',
  notice: 'Notice',
} as const

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—'
const day = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'
const minutes = (sec: number | null) =>
  sec === null
    ? '—'
    : sec >= 3600
      ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`
      : `${Math.round(sec / 60)} min`

type Tab = 'trace' | 'appeals' | 'takedowns' | 'monitor'

export function StudioProtection() {
  const roles = useRoles()
  const admin = roles.includes('admin')
  const staff = isStaff(roles)
  const tabs: { id: Tab; label: string }[] = [
    ...(admin ? [{ id: 'trace' as const, label: 'Leak trace' }] : []),
    ...(admin ? [{ id: 'appeals' as const, label: 'Appeals' }] : []),
    { id: 'takedowns', label: 'Takedowns' },
    ...(staff ? [{ id: 'monitor' as const, label: 'YouTube suspects' }] : []),
  ]
  const [tab, setTab] = useState<Tab>(admin ? 'trace' : 'takedowns')
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Protection"
        description="Trace a leaked recording to its session, track takedowns per platform, and review copies the daily YouTube search found. Nothing here is filed or sent automatically."
      />
      <div role="tablist" aria-label="Protection" className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`protection-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`protection-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`${btn} ${tab === t.id ? 'bg-accent border-accent' : ''}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`protection-panel-${tab}`} aria-labelledby={`protection-tab-${tab}`}>
        {tab === 'trace' && admin && <LeakTrace />}
        {tab === 'appeals' && admin && <Appeals />}
        {tab === 'takedowns' && <Takedowns staff={staff} />}
        {tab === 'monitor' && staff && <Monitor admin={admin} />}
      </div>
    </div>
  )
}

// ---- Appeals (admins, D-128) --------------------------------------------------------------------

function restrictionText(a: Appeal): string {
  if (a.suspended && a.premieres) return 'Suspended and barred from premieres'
  return a.suspended ? 'Suspended' : 'Barred from premieres'
}

function Appeals() {
  const [view, setView] = useState<'open' | 'decided'>('open')
  const page = useLoad(() => protectionApi.appeals(view), view)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-2 max-w-prose text-sm text-pretty">
        Holders appeal from the link in their restriction email. Overturning lifts what that
        restriction did; either way the holder is emailed your note, and the decision is in the
        audit log.
      </p>
      <Field label="Show">
        <select
          className={input}
          value={view}
          onChange={(e) => setView(e.target.value as 'open' | 'decided')}
        >
          <option value="open">
            Waiting for a decision{page.data ? ` (${page.data.open})` : ''}
          </option>
          <option value="decided">Decided</option>
        </select>
      </Field>
      {page.error && <LoadError message={page.error} onRetry={page.reload} />}
      {!page.data && !page.error && <Loading />}
      {page.data && page.data.items.length === 0 && (
        <Notice kind="ok">
          {view === 'open' ? 'No appeals are waiting.' : 'No appeals decided yet.'}
        </Notice>
      )}
      {page.data?.items.map((a) => (
        <AppealCard key={a.id} appeal={a} onDone={page.reload} />
      ))}
    </div>
  )
}

function AppealCard({ appeal: a, onDone }: { appeal: Appeal; onDone: () => void }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const decide = async (outcome: 'upheld' | 'overturned') => {
    setBusy(true)
    setError('')
    try {
      await protectionApi.decideAppeal(a.id, outcome, note.trim())
      onDone()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const open = a.status === 'open'
  return (
    <section
      aria-label={`Appeal from ${a.display_name}`}
      className="bg-surface flex flex-col gap-3 rounded-3xl p-5 text-sm"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-semibold">
          {a.display_name} <span className="text-muted text-sm font-normal">{a.email}</span>
        </h3>
        <span className="text-muted">
          {open
            ? `Sent ${when(a.submitted_at)}`
            : `${a.status === 'overturned' ? 'Overturned' : 'Upheld'} ${when(a.decided_at)}`}
        </span>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <div>
          <dt className="text-muted">Restriction, {day(a.restricted_at)}</dt>
          <dd>
            {restrictionText(a)}
            {a.code ? ` (code ${a.code})` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-muted">Now</dt>
          <dd>
            {a.still_suspended || a.still_blocked
              ? [a.still_suspended && 'suspended', a.still_blocked && 'barred from premieres']
                  .filter(Boolean)
                  .join(', ')
              : 'No restriction in place'}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-muted">Reason the holder was given</dt>
          <dd>{a.reason}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-muted">Their appeal</dt>
          <dd className="whitespace-pre-line">{a.message}</dd>
        </div>
        {!open && a.decision_note && (
          <div className="sm:col-span-2">
            <dt className="text-muted">Your note to them</dt>
            <dd className="whitespace-pre-line">{a.decision_note}</dd>
          </div>
        )}
      </dl>
      {open && (
        <>
          <Field label="Note to the holder (sent in the decision email)">
            <textarea
              className={input}
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {error && <Notice kind="error">{error}</Notice>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={busy || note.trim().length < 3}
              onClick={() => decide('overturned')}
            >
              Overturn and lift
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy || note.trim().length < 3}
              onClick={() => decide('upheld')}
            >
              Uphold
            </button>
          </div>
        </>
      )}
    </section>
  )
}

// ---- Leak trace (admins) ------------------------------------------------------------------------

function LeakTrace() {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<TraceResult | null>(null)

  const look = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(await protectionApi.trace(code))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <form onSubmit={look} className="bg-surface flex flex-col gap-3 rounded-3xl p-5">
        <Field
          label="Code seen in the copy"
          hint="8 letters and numbers, like QX7M-RK42. Every look-up is recorded in the audit log."
        >
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${input} max-w-xs font-mono uppercase`}
          />
        </Field>
        <div>
          <button type="submit" disabled={busy || code.trim().length < 8} className={primary}>
            {busy ? 'Looking…' : 'Trace'}
          </button>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
      {result && <TraceCard result={result} />}
    </div>
  )
}

function TraceCard({ result }: { result: TraceResult }) {
  const [account, setAccount] = useState<TraceAccount | null>(result.account)
  const s = result.session
  return (
    <section aria-label="Trace result" className="bg-surface flex flex-col gap-4 rounded-3xl p-5">
      <div>
        <h2 className="font-display text-xl font-bold">
          <span className="font-mono">{result.code}</span>: {result.title}
        </h2>
        <p className="text-text-2 text-sm">
          Issued {when(result.issued_at)} for{' '}
          {result.reason === 'premiere' ? 'a premiere' : 'a title its producer protects'}.
        </p>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Row k="Session" v={<span className="font-mono">{s.id}</span>} />
        <Row k="Device" v={s.device || '—'} />
        <Row k="Country" v={s.territory || '—'} />
        <Row
          k="Network"
          v={s.network_hash ? <span className="font-mono">{s.network_hash}</span> : '—'}
        />
        <Row k="Started" v={when(s.started_at)} />
        <Row k="Last seen" v={when(s.last_seen_at)} />
        <Row k="Ended" v={when(s.ended_at)} />
        <Row k="Watched" v={minutes(s.played_seconds)} />
        {s.party_id && <Row k="Watch party" v={<span className="font-mono">{s.party_id}</span>} />}
      </dl>
      {account ? (
        <AccountPanel account={account} code={result.code} onChange={setAccount} />
      ) : (
        <p className="text-text-2 text-sm">
          A guest session: no account to act on. The network above can be matched against other
          sessions.
        </p>
      )}
    </section>
  )
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-muted w-24 shrink-0">{k}</dt>
      <dd className="min-w-0 break-all">{v}</dd>
    </div>
  )
}

function AccountPanel({
  account,
  code,
  onChange,
}: {
  account: TraceAccount
  code: string
  onChange: (a: TraceAccount) => void
}) {
  const [reason, setReason] = useState(
    'A recording of a premiere watched on this account was shared online.',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const restricted = account.premiere_blocked || !!account.suspended_at

  const act = async (fn: () => Promise<TraceAccount>, message: string) => {
    setBusy(true)
    setError('')
    setDone('')
    try {
      onChange(await fn())
      setDone(message)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-border flex flex-col gap-3 border-t pt-4">
      <h3 className="font-semibold">Account</h3>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Row k="Name" v={account.display_name} />
        <Row k="Email" v={account.email} />
        <Row k="Joined" v={day(account.created_at)} />
        <Row k="Watermarked" v={`${account.watermarked_sessions} sessions`} />
        <Row k="Premieres" v={account.premiere_blocked ? 'Blocked' : 'Allowed'} />
        <Row
          k="Account"
          v={
            account.suspended_at
              ? `Suspended ${day(account.suspended_at)}${account.suspended_reason ? `: ${account.suspended_reason}` : ''}`
              : 'Active'
          }
        />
      </dl>
      {!(account.premiere_blocked && account.suspended_at) && (
        <div className="flex flex-col gap-2">
          <Field label="Reason (the account holder reads this in the email, with a link to appeal; also kept in the audit log)">
            <input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              className={input}
            />
          </Field>
          <div>
            <button
              type="button"
              disabled={busy || reason.trim().length < 3}
              onClick={() =>
                act(
                  () =>
                    protectionApi.restrict(account.id, {
                      block_premieres: true,
                      suspend: true,
                      reason: reason.trim(),
                      code,
                    }),
                  'Blocked from premieres and suspended. Their sessions were signed out, and they were emailed the reason with a link to appeal.',
                )
              }
              className={primary}
            >
              Block from premieres and suspend
            </button>
          </div>
        </div>
      )}
      {restricted && (
        <div className="flex flex-wrap gap-2">
          {account.premiere_blocked && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(
                  () => protectionApi.lift(account.id, { premieres: true, suspension: false }),
                  'Premieres allowed again.',
                )
              }
              className={btn}
            >
              Allow premieres again
            </button>
          )}
          {account.suspended_at && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(
                  () => protectionApi.lift(account.id, { premieres: false, suspension: true }),
                  'Account reinstated.',
                )
              }
              className={btn}
            >
              Reinstate account
            </button>
          )}
        </div>
      )}
      <p className="text-muted text-xs">
        Tickets already bought are not refunded automatically: an editor can refund them from
        Payments.
      </p>
      {done && <Notice kind="ok">{done}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  )
}

// ---- Takedowns ----------------------------------------------------------------------------------

function Takedowns({ staff }: { staff: boolean }) {
  const [status, setStatus] = useState<TakedownStatus | ''>('')
  const [platform, setPlatform] = useState<PiracyPlatform | ''>('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const page = useLoad(
    () =>
      protectionApi.takedowns({
        status: status || undefined,
        platform: platform || undefined,
      }),
    `${status}|${platform}`,
  )

  if (openId) {
    return (
      <CaseDetail
        id={openId}
        staff={staff}
        onBack={() => {
          setOpenId(null)
          page.reload()
        }}
      />
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Status">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as TakedownStatus | '')}
            className={input}
          >
            <option value="">Open cases</option>
            {(Object.keys(CASE_LABEL) as TakedownStatus[]).map((s) => (
              <option key={s} value={s}>
                {CASE_LABEL[s]}
                {page.data ? ` (${page.data.counts[s]})` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Platform">
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value as PiracyPlatform | '')}
            className={input}
          >
            <option value="">All platforms</option>
            {(Object.keys(PLATFORM_LABEL) as PiracyPlatform[]).map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
        </Field>
        <button
          type="button"
          onClick={() => setAsking((a) => !a)}
          className={btn}
          aria-expanded={asking}
        >
          Request a takedown
        </button>
      </div>
      {asking && (
        <RequestForm
          onDone={(id) => {
            setAsking(false)
            setOpenId(id)
          }}
        />
      )}
      {page.error && <LoadError message={page.error} onRetry={page.reload} />}
      {!page.data && !page.error && <Loading label="Loading takedown cases" />}
      {page.data && page.data.items.length === 0 && (
        <p className="bg-surface text-text-2 rounded-2xl p-4">No cases here.</p>
      )}
      {page.data && page.data.items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Takedown cases</caption>
            <thead className="text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Title</th>
                <th className="py-2 pr-3 font-medium">Platform</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Source</th>
                <th className="py-2 pr-3 font-medium">Opened</th>
                <th className="py-2 pr-3 font-medium">Notice sent</th>
                <th className="py-2 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody>
              {page.data.items.map((c) => (
                <tr key={c.id} className="border-border border-t">
                  <td className="py-2 pr-3">
                    <button
                      type="button"
                      onClick={() => setOpenId(c.id)}
                      className="text-accent-text min-h-11 text-left underline underline-offset-4"
                    >
                      {c.title}
                    </button>
                  </td>
                  <td className="py-2 pr-3">{PLATFORM_LABEL[c.platform]}</td>
                  <td className="py-2 pr-3">{CASE_LABEL[c.status]}</td>
                  <td className="py-2 pr-3">
                    {SOURCE_LABEL[c.source]}
                    {c.reports > 1 ? ` (${c.reports} reports)` : ''}
                  </td>
                  <td className="py-2 pr-3">{day(c.created_at)}</td>
                  <td className="py-2 pr-3">{day(c.notice_sent_at)}</td>
                  <td className="py-2">{day(c.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function RequestForm({ onDone }: { onDone: (caseId: string) => void }) {
  const titles = useLoad(() => studioApi.titles(), 'titles')
  const [titleId, setTitleId] = useState('')
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const c = await protectionApi.requestTakedown({ title_id: titleId, url: url.trim(), note })
      onDone(c.id)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="bg-surface flex flex-col gap-3 rounded-3xl p-5">
      <Field label="Title">
        <select value={titleId} onChange={(e) => setTitleId(e.target.value)} className={input}>
          <option value="">Choose a title</option>
          {titles.data?.items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Link to the copy" hint="The platform is worked out from the link.">
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
          className={input}
        />
      </Field>
      <Field label="Note (optional)">
        <textarea
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className={`${input} py-2`}
        />
      </Field>
      {titles.error && <Notice kind="error">{titles.error}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <div>
        <button
          type="submit"
          disabled={busy || !titleId || url.trim().length < 8}
          className={primary}
        >
          {busy ? 'Sending…' : 'Open a case'}
        </button>
      </div>
    </form>
  )
}

function CaseDetail({ id, staff, onBack }: { id: string; staff: boolean; onBack: () => void }) {
  const detail = useLoad(() => protectionApi.takedown(id), id)
  const [note, setNote] = useState('')
  const [statusNote, setStatusNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<TakedownNotice | null>(null)
  const [copied, setCopied] = useState(false)

  const run = async (fn: () => Promise<TakedownDetail>) => {
    setBusy(true)
    setError('')
    try {
      detail.set(await fn())
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }
  const draft = async () => {
    setError('')
    try {
      setNotice(await protectionApi.notice(id))
      setCopied(false)
    } catch (err) {
      setError(errorText(err))
    }
  }
  const copy = async () => {
    if (!notice) return
    try {
      await navigator.clipboard.writeText(`${notice.subject}\n\n${notice.body}`)
      setCopied(true)
      await protectionApi.noticeCopied(id)
      detail.reload()
    } catch (err) {
      setError(errorText(err, 'Couldn’t copy. Select the text and copy it instead.'))
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <button type="button" onClick={onBack} className={btn}>
          Back to the queue
        </button>
      </div>
      {detail.error && <LoadError message={detail.error} onRetry={detail.reload} />}
      {!detail.data && !detail.error && <Loading label="Loading the case" />}
      {detail.data && (
        <>
          <section aria-label="Case" className="bg-surface flex flex-col gap-3 rounded-3xl p-5">
            <h2 className="font-display text-xl font-bold">
              {detail.data.title} on {PLATFORM_LABEL[detail.data.platform]}
            </h2>
            <p className="text-text-2 text-sm break-all">
              {/* Shown as text, never as a link: nobody here should open the copy by accident. */}
              <span className="font-mono">{detail.data.url}</span>
            </p>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <Row k="Status" v={CASE_LABEL[detail.data.status]} />
              <Row k="Source" v={SOURCE_LABEL[detail.data.source]} />
              <Row k="Reports" v={String(detail.data.reports)} />
              <Row k="Opened" v={when(detail.data.created_at)} />
              <Row k="Notice sent" v={when(detail.data.notice_sent_at)} />
              <Row k="Removed" v={when(detail.data.removed_at)} />
              <Row k="Closed" v={when(detail.data.closed_at)} />
            </dl>
            {staff && detail.data.can_manage && (
              <div className="border-border flex flex-col gap-2 border-t pt-3">
                <Field label="Note with the status change (optional)">
                  <input
                    value={statusNote}
                    onChange={(e) => setStatusNote(e.target.value)}
                    className={input}
                  />
                </Field>
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(CASE_LABEL) as TakedownStatus[])
                    .filter((s) => s !== detail.data?.status)
                    .map((s) => (
                      <button
                        key={s}
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (await run(() => protectionApi.setStatus(id, s, statusNote.trim())))
                            setStatusNote('')
                        }}
                        className={btn}
                      >
                        {CASE_LABEL[s]}
                      </button>
                    ))}
                </div>
              </div>
            )}
          </section>

          {staff && (
            <section
              aria-label="Notice draft"
              className="bg-surface flex flex-col gap-3 rounded-3xl p-5"
            >
              <h3 className="font-semibold">Notice draft</h3>
              {!notice ? (
                <div>
                  <button type="button" onClick={draft} className={btn}>
                    Prepare the notice
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-gold-text text-sm font-semibold">{notice.review_note}</p>
                  <p className="text-text-2 text-sm">Where to send it: {notice.where_to_send}</p>
                  <Field label="Subject">
                    <input readOnly value={notice.subject} className={input} />
                  </Field>
                  <Field label="Notice">
                    <textarea
                      readOnly
                      value={notice.body}
                      rows={14}
                      className={`${input} py-2 font-mono text-sm`}
                    />
                  </Field>
                  <div className="flex flex-wrap items-center gap-3">
                    <button type="button" onClick={copy} className={primary}>
                      Copy the notice
                    </button>
                    {copied && (
                      <Notice kind="ok">
                        Copied. Mark the case “Notice sent” once you send it.
                      </Notice>
                    )}
                  </div>
                </>
              )}
            </section>
          )}

          <section aria-label="History" className="bg-surface flex flex-col gap-3 rounded-3xl p-5">
            <h3 className="font-semibold">History</h3>
            <ol className="flex flex-col gap-2 text-sm">
              {detail.data.events.map((ev, i) => (
                <li key={i} className="flex flex-wrap gap-x-3">
                  <span className="text-muted w-40 shrink-0">{when(ev.at)}</span>
                  <span>
                    {EVENT_LABEL[ev.kind]}
                    {ev.status ? `: ${CASE_LABEL[ev.status]}` : ''}
                    {ev.actor ? ` by ${ev.actor}` : ''}
                    {ev.note ? ` (${ev.note})` : ''}
                  </span>
                </li>
              ))}
            </ol>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (await run(() => protectionApi.addNote(id, note.trim()))) setNote('')
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <div className="min-w-0 flex-1">
                <Field label="Add a note">
                  <input
                    value={note}
                    maxLength={2000}
                    onChange={(e) => setNote(e.target.value)}
                    className={input}
                  />
                </Field>
              </div>
              <button type="submit" disabled={busy || !note.trim()} className={btn}>
                Add note
              </button>
            </form>
          </section>
          {error && <Notice kind="error">{error}</Notice>}
        </>
      )}
    </div>
  )
}

// ---- YouTube suspects (staff) -------------------------------------------------------------------

function Monitor({ admin }: { admin: boolean }) {
  const status = useLoad(() => protectionApi.monitor(), 'monitor')
  const [view, setView] = useState<MonitorHit['status']>('new')
  const hits = useLoad(() => protectionApi.hits(view), view)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')

  const review = async (h: MonitorHit, action: 'dismiss' | 'open') => {
    setBusy(h.id)
    setError('')
    setOk('')
    try {
      if (action === 'dismiss') await protectionApi.dismissHit(h.id)
      else await protectionApi.openCase(h.id)
      setOk(action === 'dismiss' ? 'Dismissed.' : 'Case opened in Takedowns.')
      hits.reload()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy('')
    }
  }
  const runNow = async () => {
    setError('')
    setOk('')
    try {
      await protectionApi.runMonitor()
      setOk('The search is queued. Suspects appear here as it finds them.')
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {status.error && <LoadError message={status.error} onRetry={status.reload} />}
      {status.data && (
        <section
          aria-label="Search status"
          className="bg-surface flex flex-col gap-2 rounded-3xl p-5 text-sm"
        >
          <p>
            {status.data.enabled
              ? `Searching YouTube daily: ${status.data.searched_today} of ${status.data.searches_per_day} searches used today (the quota resets at midnight Pacific time).`
              : 'The YouTube search is off: no API key is set. Suspects appear here once it is.'}
          </p>
          <p className="text-text-2">
            Last run: {when(status.data.last_run_at)}. Titles not yet searched:{' '}
            {status.data.titles_never_searched}.
          </p>
          <p className="text-text-2">
            Only long videos whose name matches one of our titles are listed. Nothing is reported to
            YouTube automatically: open a case, check it, then send the notice yourself.
          </p>
          {admin && (
            <div>
              <button type="button" onClick={runNow} className={btn}>
                Run now
              </button>
            </div>
          )}
        </section>
      )}
      <Field label="Show">
        <select
          value={view}
          onChange={(e) => setView(e.target.value as MonitorHit['status'])}
          className={`${input} max-w-xs`}
        >
          <option value="new">To review</option>
          <option value="case_opened">Case opened</option>
          <option value="dismissed">Dismissed</option>
        </select>
      </Field>
      {ok && <Notice kind="ok">{ok}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {hits.error && <LoadError message={hits.error} onRetry={hits.reload} />}
      {!hits.data && !hits.error && <Loading label="Loading suspects" />}
      {hits.data && hits.data.items.length === 0 && (
        <p className="bg-surface text-text-2 rounded-2xl p-4">No suspects here.</p>
      )}
      <ul className="flex flex-col gap-3">
        {hits.data?.items.map((h) => (
          <li key={h.id} className="bg-surface flex flex-col gap-2 rounded-2xl p-4 text-sm">
            <p className="font-semibold">{h.video_title}</p>
            <p className="text-text-2">
              {h.channel_title} · {minutes(h.duration_sec)} · published {day(h.published_at)} ·
              matches <span className="text-text">{h.title}</span>
            </p>
            <p className="text-muted">{h.reason}</p>
            <p className="text-muted font-mono break-all">{h.url}</p>
            {h.status === 'new' && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => review(h, 'open')}
                  className={primary}
                >
                  Open a case
                </button>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => review(h, 'dismiss')}
                  className={btn}
                >
                  Not a copy
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

'use client'

import { useState } from 'react'

import { type DemandPeriod, requestsApi } from '@/lib/api/requests'
import { studioApi } from '@/lib/api/studio'
import type { DemandGroup, StudioTitle } from '@/lib/api/types'

import {
  btn,
  can,
  errorText,
  input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  useLoad,
  useRoles,
} from './kit'

const PERIODS: { value: DemandPeriod; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '28', label: '28 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
]
const STATUSES = [
  { value: '', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'linked', label: 'Linked' },
  { value: 'declined', label: 'Declined' },
] as const
type StatusFilter = (typeof STATUSES)[number]['value']

const STATUS_TONE: Record<DemandGroup['status'], string> = {
  open: 'bg-white/10 text-text-2',
  linked: 'bg-gold/15 text-gold-text',
  declined: 'bg-white/5 text-muted',
}
const STATUS_TEXT: Record<DemandGroup['status'], string> = {
  open: 'Open',
  linked: 'Linked',
  declined: 'Declined',
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

function TitlePicker({ group, onLink }: { group: DemandGroup; onLink: (id: string) => void }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<StudioTitle[] | null>(null)
  const [error, setError] = useState('')
  return (
    <div className="flex flex-col gap-2">
      {group.suggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-text-2 text-sm">Close names in the catalogue:</span>
          {group.suggestions.map((s) => (
            <button key={s.id} type="button" className={btn} onClick={() => onLink(s.id)}>
              Link to {s.title}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="flex flex-wrap gap-2"
        role="search"
        aria-label={`Find a title for ${group.label}`}
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          studioApi.titles({ q }).then(
            (r) => setFound(r.items.slice(0, 6)),
            (err: unknown) => setError(errorText(err)),
          )
        }}
      >
        <input
          className={`${input} max-w-xs`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search the catalogue"
          aria-label="Search the catalogue"
        />
        <button type="submit" className={btn} disabled={q.trim().length < 2}>
          Find
        </button>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {found ? (
        found.length === 0 ? (
          <p className="text-text-2 text-sm">No titles match.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Matching titles">
            {found.map((t) => (
              <li key={t.id}>
                <button type="button" className={btn} onClick={() => onLink(t.id)}>
                  Link to {t.title}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}

function Group({ g, onChanged }: { g: DemandGroup; onChanged: (msg: string) => void }) {
  const roles = useRoles()
  const editor = can(roles, 'editor')
  const [mode, setMode] = useState<'link' | 'decline' | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = (fn: () => Promise<{ requests: number }>, done: (n: number) => string) => {
    setBusy(true)
    setError('')
    fn().then(
      (r) => {
        setBusy(false)
        setMode(null)
        onChanged(done(r.requests))
      },
      (err: unknown) => {
        setBusy(false)
        setError(errorText(err))
      },
    )
  }
  const plural = (n: number) => `${n} request${n === 1 ? '' : 's'}`
  return (
    <li className="bg-surface flex flex-col gap-3 rounded-2xl p-4" aria-label={g.label}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold">
            {g.label}
            {g.years.length ? (
              <span className="text-muted font-sans text-sm font-normal">
                {' '}
                ({g.years.join(', ')})
              </span>
            ) : null}
          </h2>
          <p className="text-text-2 text-sm">
            {g.kind === 'title' ? 'Catalogue title, out of region' : 'Asked for by name'} · first{' '}
            {day(g.first_at)}, latest {day(g.last_at)}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-right">
            <span className="font-display text-2xl font-extrabold">{g.in_period}</span>
            <span className="text-text-2 block text-xs">
              in period · {g.requests} in all
              {g.arrived ? ` · ${g.arrived} arrived` : ''}
            </span>
          </p>
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_TONE[g.status]}`}
          >
            {STATUS_TEXT[g.status]}
          </span>
        </div>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">Where they are</dt>
          <dd>{g.countries.map((c) => `${c.country} ${c.requests}`).join(' · ') || '–'}</dd>
        </div>
        <div>
          <dt className="text-muted">
            {g.status === 'declined' ? 'Declined because' : 'Linked to'}
          </dt>
          <dd>
            {g.status === 'declined' ? g.decline_reason : g.title ? g.title.title : 'Not yet'}
          </dd>
        </div>
      </dl>
      {g.notes.length ? (
        <ul className="text-text-2 flex flex-col gap-1 text-sm" aria-label="Notes from viewers">
          {g.notes.map((n, i) => (
            <li key={i}>“{n}”</li>
          ))}
        </ul>
      ) : null}
      {editor ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {g.status !== 'linked' && g.kind === 'text' ? (
              <button
                type="button"
                className={btn}
                aria-expanded={mode === 'link'}
                onClick={() => setMode(mode === 'link' ? null : 'link')}
              >
                Link to a title
              </button>
            ) : null}
            {g.status !== 'declined' ? (
              <button
                type="button"
                className={btn}
                aria-expanded={mode === 'decline'}
                onClick={() => setMode(mode === 'decline' ? null : 'decline')}
              >
                Decline
              </button>
            ) : null}
            {g.status === 'declined' || (g.status === 'linked' && g.kind === 'text') ? (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() =>
                  act(
                    () => requestsApi.reopen(g.key),
                    (n) => `${g.label}: ${plural(n)} reopened.`,
                  )
                }
              >
                Reopen
              </button>
            ) : null}
          </div>
          {mode === 'link' ? (
            <TitlePicker
              group={g}
              onLink={(id) =>
                act(
                  () => requestsApi.link(g.key, id),
                  (n) =>
                    `${g.label}: ${plural(n)} linked. Each requester hears when it is watchable for them.`,
                )
              }
            />
          ) : null}
          {mode === 'decline' ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                act(
                  () => requestsApi.decline(g.key, reason),
                  (n) => `${g.label}: ${plural(n)} declined.`,
                )
              }}
            >
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
                Reason, shown to each requester
                <input
                  className={input}
                  value={reason}
                  maxLength={200}
                  minLength={2}
                  required
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="We couldn’t reach the rights owner."
                />
              </label>
              <button type="submit" className={primary} disabled={busy}>
                Decline {plural(g.requests - g.arrived)}
              </button>
            </form>
          ) : null}
          {error ? <Notice kind="error">{error}</Notice> : null}
        </div>
      ) : null}
    </li>
  )
}

/** Studio demand dashboard (D-092): what viewers ask for, grouped by film, never who asked. */
export function RequestsDemand() {
  const [days, setDays] = useState<DemandPeriod>('28')
  const [status, setStatus] = useState<StatusFilter>('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [message, setMessage] = useState('')
  const load = useLoad(
    () => requestsApi.demand({ days, status: status || undefined, q: search || undefined }),
    `${days}|${status}|${search}`,
  )
  const d = load.data
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Requests"
        description="Films viewers asked for, grouped by film. You see how many and where, never who. Link a group to a title and each requester is told when it is watchable for them."
        actions={
          <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                aria-pressed={days === p.value}
                onClick={() => setDays(p.value)}
                className={`${btn} ${days === p.value ? 'border-text-2 bg-white/10' : ''}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        }
      />
      {d ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Requests in period', d.totals.in_period],
            ['Films asked for', d.totals.groups],
            ['Open', d.totals.open],
            ['Arrived', d.totals.arrived],
          ].map(([label, value]) => (
            <div key={label} className="bg-surface rounded-2xl p-4">
              <dt className="text-text-2 text-sm">{label}</dt>
              <dd className="font-display text-2xl font-extrabold">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Status" className="flex flex-wrap gap-2">
          {STATUSES.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={status === s.value}
              onClick={() => setStatus(s.value)}
              className={`${btn} ${status === s.value ? 'border-text-2 bg-white/10' : ''}`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            setSearch(q.trim())
          }}
        >
          <input
            className={`${input} w-56`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search requests"
            aria-label="Search requests"
          />
          <button type="submit" className={btn}>
            Search
          </button>
        </form>
      </div>
      {message ? <Notice kind="ok">{message}</Notice> : null}
      {load.error ? (
        <LoadError message={load.error} onRetry={load.reload} />
      ) : !d ? (
        <Loading label="Loading requests" />
      ) : d.groups.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">
          {search || status ? 'No requests match.' : 'No requests in this period.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Requested films">
          {d.groups.map((g) => (
            <Group
              key={g.key}
              g={g}
              onChanged={(msg) => {
                setMessage(msg)
                load.reload()
              }}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

'use client'

import { useState } from 'react'

import { onboardingApi } from '@/lib/api/onboarding'
import type { ApplicationStatus, QueuedApplication } from '@/lib/api/types'
import { countryName } from '@/lib/countries'
import { languageName } from '@/lib/languages'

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

const TABS: { value: ApplicationStatus; label: string }[] = [
  { value: 'pending', label: 'To read' },
  { value: 'approved', label: 'Approved' },
  { value: 'declined', label: 'Declined' },
  { value: 'withdrawn', label: 'Withdrawn' },
]

const ROLE: Record<QueuedApplication['applicant_role'], string> = {
  producer: 'Producer',
  director: 'Director',
  distributor: 'Distributor',
  rights_holder: 'Rights holder',
}

const when = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Row({ a, onDone }: { a: QueuedApplication; onDone: (text: string) => void }) {
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = (run: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setError('')
    run().then(
      () => onDone(done),
      (err: unknown) => {
        setBusy(false)
        setError(errorText(err))
      },
    )
  }
  return (
    <li className="bg-surface flex flex-col gap-3 rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold">
            {a.film_title}{' '}
            <span className="text-muted font-normal">
              ({a.film_kind === 'series' ? 'Series' : 'Film'}, {a.film_year},{' '}
              {languageName(a.film_language)})
            </span>
          </h2>
          <p className="text-text-2 text-sm">
            {a.legal_name}
            {a.company ? ` · ${a.company}` : ''} · {ROLE[a.applicant_role]} ·{' '}
            {countryName(a.country)}
          </p>
          <p className="text-muted text-xs">
            {a.account_name} · {a.account_email} · applied {when(a.created_at)}
            {a.earlier ? ` · ${a.earlier} earlier application${a.earlier === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        <span className="text-text-2 rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold">
          {a.rights_statement === 'own_all' ? 'Owns all rights' : 'Holds a licence'}
        </span>
      </div>
      <p className="text-text-2 text-sm whitespace-pre-line">{a.synopsis}</p>
      {a.note ? <p className="text-text-2 text-sm">Note: “{a.note}”</p> : null}
      <dl className="text-text-2 grid gap-1 text-sm sm:grid-cols-2">
        {a.screener_url ? (
          <div>
            <dt className="text-muted inline">Screener: </dt>
            <dd className="inline break-all">
              <a href={a.screener_url} target="_blank" rel="noopener noreferrer nofollow">
                {a.screener_url}
              </a>
            </dd>
          </div>
        ) : null}
        {a.website ? (
          <div>
            <dt className="text-muted inline">Website: </dt>
            <dd className="inline break-all">
              <a href={a.website} target="_blank" rel="noopener noreferrer nofollow">
                {a.website}
              </a>
            </dd>
          </div>
        ) : null}
        {a.phone ? (
          <div>
            <dt className="text-muted inline">Phone: </dt>
            <dd className="inline">{a.phone}</dd>
          </div>
        ) : null}
      </dl>
      {a.status === 'declined' && a.decline_reason ? (
        <p className="text-muted text-sm">Declined: {a.decline_reason}</p>
      ) : null}
      {a.status === 'pending' ? (
        declining ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              act(() => onboardingApi.decline(a.id, reason.trim()), `Declined ${a.film_title}.`)
            }}
          >
            <label className="flex flex-col gap-1 text-sm font-medium">
              Reason (sent to the applicant)
              <textarea
                className={`${input} min-h-20 py-2`}
                value={reason}
                required
                minLength={2}
                maxLength={300}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={primary} disabled={busy}>
                Send and decline
              </button>
              <button type="button" className={btn} onClick={() => setDeclining(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={busy}
              onClick={() =>
                act(
                  () => onboardingApi.approve(a.id),
                  `Approved ${a.legal_name}: they can now submit films.`,
                )
              }
            >
              Approve
            </button>
            <button type="button" className={btn} onClick={() => setDeclining(true)}>
              Decline…
            </button>
          </div>
        )
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
    </li>
  )
}

/** "Submit your film" applications (D-101): approve (the account becomes a creator) or decline. */
export function ProducerApplications() {
  const roles = useRoles()
  const [status, setStatus] = useState<ApplicationStatus>('pending')
  const [msg, setMsg] = useState('')
  const data = useLoad(() => onboardingApi.queue(status), status)
  if (!can(roles, 'editor')) {
    return <Notice kind="error">Applications are for editors.</Notice>
  }
  return (
    <>
      <PageHeader
        title="Applications"
        description="Producers and rights holders who answered the open call. Approving one gives the account the creator role, so they can add titles and accept the licence."
      />
      <div role="tablist" aria-label="Application status" className="flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={status === t.value}
            onClick={() => {
              setStatus(t.value)
              setMsg('')
            }}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-medium ${status === t.value ? 'bg-accent' : 'hover:bg-white/10'}`}
          >
            {t.label}
            {t.value === 'pending' && data.data ? ` (${data.data.pending})` : ''}
          </button>
        ))}
      </div>
      {msg ? <Notice kind="ok">{msg}</Notice> : null}
      {data.error ? (
        <LoadError message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Loading />
      ) : data.data.items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">
          {status === 'pending' ? 'No applications to read.' : 'None here.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Applications">
          {data.data.items.map((a) => (
            <Row
              key={a.id}
              a={a}
              onDone={(text) => {
                setMsg(text)
                data.reload()
              }}
            />
          ))}
        </ul>
      )}
    </>
  )
}

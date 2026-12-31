'use client'

import Link from 'next/link'
import { lazy, Suspense, useEffect, useState } from 'react'

import { API_MODE } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import type { ProcessingJob, StudioCollection, StudioRole, StudioTitle } from '@/lib/api/types'
import { formatBytes } from '@/lib/bytes'
import { FEATURES } from '@/lib/features'

import { BlockedWords } from './BlockedWords'

// Today's email against the daily cap (D-143): its own chunk, admins only.
const EmailQueueCard = lazy(() => import('./EmailQueueCard'))
import { CircleModeration } from './CircleModeration'
import { PartyChatModeration } from './PartyChatModeration'
import { JobProgress } from './JobProgress'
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

function Forbidden() {
  return <p className="bg-surface rounded-2xl p-6">Your role can’t open this page.</p>
}

// ---- Processing ---------------------------------------------------------------------------------

export function ProcessingPage() {
  const [jobs, setJobs] = useState<ProcessingJob[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = () =>
      studioApi.jobs().then(
        ({ items }) => {
          if (!live) return
          setJobs(items)
          setError(null)
          if (items.some((j) => j.stage !== 'ready' && j.stage !== 'failed'))
            timer = setTimeout(load, 1500)
        },
        (err: unknown) => live && setError(errorText(err)),
      )
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [tick])
  const retry = async (id: string) => {
    try {
      await studioApi.retry(id)
      setTick((t) => t + 1)
    } catch (err) {
      setError(errorText(err))
    }
  }
  return (
    <>
      <PageHeader
        title="Processing"
        description="Upload → check → H.264 ladder (posters, audio, video) → AV1 ladder → ready. Titles can publish once the H.264 ladder is done."
      />
      {error && <LoadError message={error} onRetry={() => setTick((t) => t + 1)} />}
      {!jobs ? (
        !error && <Loading />
      ) : jobs.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">
          No uploads yet. Upload a video from a title’s Video tab.
        </p>
      ) : (
        <ul aria-label="Jobs" className="flex flex-col gap-3">
          {jobs.map((j) => (
            <li key={j.id} className="bg-surface flex flex-col gap-3 rounded-2xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  href={`/studio/titles/${j.title_id}`}
                  className="font-semibold hover:underline"
                >
                  {j.file.name}
                </Link>
                <span className="text-text-2 text-sm">
                  {formatBytes(j.file.size)} · {Math.round(j.file.duration_sec)} s
                </span>
              </div>
              <JobProgress job={j} />
              {j.stage === 'failed' && (
                <button
                  type="button"
                  onClick={() => void retry(j.id)}
                  className={`${primary} self-start`}
                >
                  Retry
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

// ---- Collections --------------------------------------------------------------------------------

function CollectionEditor({
  c,
  titles,
  onSaved,
}: {
  c: StudioCollection
  titles: StudioTitle[]
  onSaved: (c: StudioCollection) => void
}) {
  const [ids, setIds] = useState(c.title_ids)
  const [name, setName] = useState(c.title)
  const [starts, setStarts] = useState(c.starts_at?.slice(0, 16) ?? '')
  const [ends, setEnds] = useState(c.ends_at?.slice(0, 16) ?? '')
  const [add, setAdd] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const byId = new Map(titles.map((t) => [t.id, t]))
  const move = (i: number, d: -1 | 1) =>
    setIds((x) => {
      const j = i + d
      if (j < 0 || j >= x.length) return x
      const n = [...x]
      ;[n[i], n[j]] = [n[j]!, n[i]!]
      return n
    })
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        setMsg(null)
        try {
          onSaved(
            await studioApi.saveCollection(c.id, {
              title: name,
              title_ids: ids,
              starts_at: starts ? new Date(starts).toISOString() : null,
              ends_at: ends ? new Date(ends).toISOString() : null,
            }),
          )
          setMsg({ kind: 'ok', text: 'Saved.' })
        } catch (err) {
          setMsg({ kind: 'error', text: errorText(err) })
        }
      }}
    >
      <Field label="Name">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={c.kind === 'hero'}
          className={input}
        />
      </Field>
      <ol aria-label={`${c.title} titles`} className="flex flex-col gap-1">
        {ids.map((id, i) => (
          <li key={id} className="bg-surface-2 flex items-center gap-2 rounded-xl px-3 py-1">
            <span className="text-text-2 w-6 text-sm tabular-nums">{i + 1}</span>
            <span className="flex-1 truncate text-sm">{byId.get(id)?.title ?? id}</span>
            <button
              type="button"
              aria-label={`Move ${byId.get(id)?.title} up`}
              onClick={() => move(i, -1)}
              className="min-h-11 min-w-11 rounded-full hover:bg-white/10"
            >
              ↑
            </button>
            <button
              type="button"
              aria-label={`Move ${byId.get(id)?.title} down`}
              onClick={() => move(i, 1)}
              className="min-h-11 min-w-11 rounded-full hover:bg-white/10"
            >
              ↓
            </button>
            <button
              type="button"
              aria-label={`Remove ${byId.get(id)?.title}`}
              onClick={() => setIds((x) => x.filter((y) => y !== id))}
              className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
            >
              Remove
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Add a published title">
          <select value={add} onChange={(e) => setAdd(e.target.value)} className={input}>
            <option value="">Choose…</option>
            {titles
              .filter((t) => t.status === 'published' && !ids.includes(t.id))
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </Field>
        <button
          type="button"
          disabled={!add}
          onClick={() => {
            setIds((x) => [...x, add])
            setAdd('')
          }}
          className={btn}
        >
          Add
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Show from" hint="Empty: always.">
          <input
            type="datetime-local"
            value={starts}
            onChange={(e) => setStarts(e.target.value)}
            className={input}
          />
        </Field>
        <Field label="Show until">
          <input
            type="datetime-local"
            value={ends}
            onChange={(e) => setEnds(e.target.value)}
            className={input}
          />
        </Field>
      </div>
      <button type="submit" className={`${primary} self-start`}>
        Save {c.kind === 'hero' ? 'hero' : 'row'}
      </button>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </form>
  )
}

export function CollectionsPage() {
  const roles = useRoles()
  const data = useLoad(
    () => Promise.all([studioApi.collections(), studioApi.titles()]),
    'collections',
  )
  const [open, setOpen] = useState<string | null>(null)
  if (!can(roles, 'editor')) return <Forbidden />
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  const [cols, titles] = data.data
  const setCols = (items: StudioCollection[]) => data.set([{ items }, titles])
  const move = async (id: string, d: 'up' | 'down') =>
    setCols((await studioApi.moveCollection(id, d)).items)
  return (
    <>
      <PageHeader
        title="Homepage collections"
        description="The hero (up to five titles) and the rows under it, in order, each with an optional schedule."
      />
      <ul aria-label="Collections" className="flex flex-col gap-2">
        {cols.items.map((c, i) => (
          <li key={c.id} className="bg-surface rounded-2xl p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-1 font-semibold">
                {c.title}{' '}
                <span className="text-text-2 text-sm font-normal">
                  · {c.kind === 'hero' ? 'Hero' : 'Row'} · {c.title_ids.length} titles
                </span>
              </span>
              {c.kind === 'row' && (
                <>
                  <button
                    type="button"
                    disabled={i <= 1}
                    aria-label={`Move ${c.title} up`}
                    onClick={() => void move(c.id, 'up')}
                    className={btn}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={i === cols.items.length - 1}
                    aria-label={`Move ${c.title} down`}
                    onClick={() => void move(c.id, 'down')}
                    className={btn}
                  >
                    ↓
                  </button>
                </>
              )}
              <button
                type="button"
                aria-expanded={open === c.id}
                onClick={() => setOpen(open === c.id ? null : c.id)}
                className={btn}
              >
                {open === c.id ? 'Close' : 'Edit'}
              </button>
            </div>
            {open === c.id && (
              <div className="mt-3">
                <CollectionEditor
                  c={c}
                  titles={titles.items}
                  onSaved={(n) => setCols(cols.items.map((x) => (x.id === n.id ? n : x)))}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-text-2 text-xs">
        Preview build: Home keeps its seed rows until the catalogue API reads these (Increment 5).
      </p>
    </>
  )
}

// ---- Users and roles ----------------------------------------------------------------------------

const ROLES: { role: StudioRole; label: string }[] = [
  { role: 'admin', label: 'Admin' },
  { role: 'editor', label: 'Editor' },
  { role: 'moderator', label: 'Moderator' },
  { role: 'creator', label: 'Creator' },
]

export function UsersPage() {
  const roles = useRoles()
  const data = useLoad(() => studioApi.users(), 'users')
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  if (!roles.includes('admin')) return <Forbidden />
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  const toggle = async (id: string, current: StudioRole[], role: StudioRole) => {
    setMsg(null)
    const next = current.includes(role) ? current.filter((r) => r !== role) : [...current, role]
    try {
      const u = await studioApi.setRoles(id, next)
      data.set({ items: data.data!.items.map((x) => (x.id === id ? u : x)) })
      setMsg({ kind: 'ok', text: `Roles for ${u.display_name} saved.` })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    }
  }
  const term = q.trim().toLowerCase()
  const users = data.data.items.filter(
    (u) =>
      !term || u.email.toLowerCase().includes(term) || u.display_name.toLowerCase().includes(term),
  )
  return (
    <>
      <PageHeader
        title="Users and roles"
        description="Admins do everything; editors run the catalogue; moderators work reports; creators submit their own films."
      />
      <label>
        <span className="sr-only">Search users</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by name or email"
          className={input}
        />
      </label>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <ul aria-label="Users" className="flex flex-col gap-2">
        {users.map((u) => (
          <li
            key={u.id}
            aria-label={u.display_name}
            className="bg-surface flex flex-wrap items-center gap-3 rounded-2xl p-3"
          >
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{u.display_name}</p>
              <p className="text-text-2 truncate text-sm">{u.email}</p>
            </div>
            <fieldset className="flex flex-wrap gap-2">
              <legend className="sr-only">Roles for {u.display_name}</legend>
              {ROLES.map((r) => (
                <label key={r.role} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={u.roles.includes(r.role)}
                    onChange={() => void toggle(u.id, u.roles, r.role)}
                    className="accent-accent size-5"
                  />
                  {r.label}
                </label>
              ))}
            </fieldset>
          </li>
        ))}
      </ul>
    </>
  )
}

// ---- Moderation ---------------------------------------------------------------------------------

export function ModerationPage() {
  const roles = useRoles()
  if (!can(roles, 'moderator')) return <Forbidden />
  return (
    <>
      <PageHeader
        title="Moderation"
        description="Reported Movie Circle comments and party chat, blocked words, and reports from groups, reviews and people."
      />
      <div className="flex flex-col gap-10">
        <CircleModeration />
        <PartyChatModeration />
        <BlockedWords />
        <CommunityReports />
      </div>
    </>
  )
}

function CommunityReports() {
  const data = useLoad(() => studioApi.moderation(), 'moderation')
  const [show, setShow] = useState<'open' | 'all'>('open')
  const [error, setError] = useState<string | null>(null)
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  const act = async (id: string, action: 'remove' | 'dismiss') => {
    setError(null)
    try {
      const r = await studioApi.moderate(id, action)
      data.set({ items: data.data!.items.map((x) => (x.id === id ? r : x)) })
    } catch (err) {
      setError(errorText(err))
    }
  }
  const items = data.data.items.filter((r) => show === 'all' || r.status === 'open')
  return (
    <section aria-labelledby="community-mod" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="community-mod" className="font-display text-lg font-bold">
          Community reports
        </h2>
        <label className="ml-auto text-sm">
          <span className="sr-only">Show</span>
          <select
            value={show}
            onChange={(e) => setShow(e.target.value as 'open' | 'all')}
            className={input}
          >
            <option value="open">Open reports</option>
            <option value="all">All reports</option>
          </select>
        </label>
      </div>
      <p className="text-text-2 text-sm">Removing takes the content down for everyone.</p>
      {error && <Notice kind="error">{error}</Notice>}
      {items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">
          Nothing to review. Reports from the community land here.
        </p>
      ) : (
        <ul aria-label="Reports" className="flex flex-col gap-2">
          {items.map((r) => (
            <li key={r.id} className="bg-surface flex flex-col gap-2 rounded-2xl p-4">
              <p className="text-text-2 text-sm">
                {r.target.kind} · {r.reason.replace(/_/g, ' ')} ·{' '}
                {new Date(r.created_at).toLocaleString('en-GB')} · {r.status}
              </p>
              <blockquote className="border-border border-l-2 pl-3">
                {r.excerpt || '(no text)'}
              </blockquote>
              {r.note && <p className="text-sm">Reporter’s note: {r.note}</p>}
              {r.status === 'open' && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void act(r.id, 'remove')}
                    className={primary}
                  >
                    Remove content
                  </button>
                  <button type="button" onClick={() => void act(r.id, 'dismiss')} className={btn}>
                    Dismiss
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---- Audit log ----------------------------------------------------------------------------------

export function AuditPage() {
  const roles = useRoles()
  const data = useLoad(() => studioApi.audit(), 'audit')
  if (!roles.includes('admin')) return <Forbidden />
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  return (
    <>
      <PageHeader title="Audit log" description="Every Studio change: who, what and when." />
      {data.data.items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">No changes yet.</p>
      ) : (
        <div className="bg-surface overflow-x-auto rounded-2xl p-2">
          <table className="w-full text-left text-sm">
            <thead className="text-text-2">
              <tr>
                <th scope="col" className="p-2 font-medium">
                  When
                </th>
                <th scope="col" className="p-2 font-medium">
                  Who
                </th>
                <th scope="col" className="p-2 font-medium">
                  What
                </th>
                <th scope="col" className="p-2 font-medium">
                  On
                </th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((e) => (
                <tr key={e.id} className="border-border border-t">
                  <td className="p-2 whitespace-nowrap tabular-nums">
                    {new Date(e.at).toLocaleString('en-GB')}
                  </td>
                  <td className="p-2">{e.actor}</td>
                  <td className="p-2">{e.action}</td>
                  <td className="p-2">{e.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

// ---- System health ------------------------------------------------------------------------------

interface Check {
  name: string
  ok: boolean
  detail: string
}

const MEDIA_ORIGIN = process.env.NEXT_PUBLIC_MEDIA_URL ?? ''

async function runChecks(): Promise<Check[]> {
  const checks: Check[] = []
  const t0 = performance.now()
  try {
    if (FEATURES.studioInsights) {
      await studioApi.overview()
      checks.push({
        name: 'API',
        ok: true,
        detail: `${API_MODE === 'mock' ? 'Mock API' : 'API'} answered in ${Math.round(performance.now() - t0)} ms`,
      })
    } else {
      // A deployed build reads the API's own readiness checks (D-099).
      const ready = await studioApi.ready()
      const ms = Math.round(performance.now() - t0)
      checks.push({ name: 'API', ok: true, detail: `Answered in ${ms} ms` })
      for (const [name, label] of [
        ['database', 'Database'],
        ['redis', 'Redis'],
        ['worker', 'Background workers'],
      ] as const) {
        const state = ready.checks[name]
        checks.push({ name: label, ok: state === 'ok', detail: state === 'ok' ? 'OK' : state })
      }
    }
  } catch (err) {
    checks.push({ name: 'API', ok: false, detail: errorText(err) })
  }
  try {
    const { items } = await studioApi.jobs()
    const failed = items.filter((j) => j.stage === 'failed').length
    const running = items.filter((j) => j.stage !== 'ready' && j.stage !== 'failed').length
    checks.push({
      name: 'Video processing',
      ok: failed === 0,
      detail: `${running} running, ${failed} failed, ${items.length} total`,
    })
  } catch (err) {
    checks.push({ name: 'Video processing', ok: false, detail: errorText(err) })
  }
  const t1 = performance.now()
  try {
    if (API_MODE === 'live') {
      // The media edge must refuse a made-up token: that proves it is up and checking (D-099).
      const res = await fetch(`${MEDIA_ORIGIN}/m/not-a-token/titles/health/health/master.m3u8`, {
        cache: 'no-store',
      })
      checks.push({
        name: 'Media delivery',
        ok: res.status === 403,
        detail:
          res.status === 403
            ? `Media edge answered in ${Math.round(performance.now() - t1)} ms`
            : `Expected a refusal (403), got HTTP ${res.status}`,
      })
    } else {
      const res = await fetch('/media/sample/h264/master.m3u8', { cache: 'no-store' })
      checks.push({
        name: 'Media delivery',
        ok: res.ok,
        detail: res.ok
          ? `Sample stream answered in ${Math.round(performance.now() - t1)} ms`
          : `HTTP ${res.status}`,
      })
    }
  } catch {
    checks.push({ name: 'Media delivery', ok: false, detail: 'The sample stream did not answer.' })
  }
  const sw =
    'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined
  checks.push({
    name: 'Service worker',
    ok: true,
    detail: sw?.active
      ? 'Active on this device'
      : 'Not registered (development build, or not supported)',
  })
  return checks
}

export function HealthPage() {
  const roles = useRoles()
  const [tick, setTick] = useState(0)
  const data = useLoad(runChecks, String(tick))
  if (!roles.includes('admin')) return <Forbidden />
  return (
    <>
      <PageHeader
        title="System health"
        description={
          API_MODE === 'mock'
            ? 'Checks run from this browser against the preview build. With the backend, this reads the API’s health checks (database, Redis, workers).'
            : 'Checks run from this browser: the API’s readiness checks and the media edge.'
        }
        actions={
          <button type="button" onClick={() => setTick((t) => t + 1)} className={btn}>
            Run again
          </button>
        }
      />
      {!data.data ? (
        <Loading />
      ) : (
        <ul aria-label="Checks" className="grid gap-3 sm:grid-cols-2">
          {data.data.map((c) => (
            <li key={c.name} className="bg-surface flex items-start gap-3 rounded-2xl p-4">
              <span
                aria-hidden
                className={`mt-1.5 size-2.5 shrink-0 rounded-full ${c.ok ? 'bg-gold' : 'bg-live'}`}
              />
              <div>
                <p className="font-semibold">
                  {c.name}: {c.ok ? 'OK' : 'Problem'}
                </p>
                <p className="text-text-2 text-sm">{c.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-6">
        <Suspense fallback={null}>
          <EmailQueueCard />
        </Suspense>
      </div>
    </>
  )
}

'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'

import { SignInGate } from '@/components/social/SignInGate'
import { Skeleton } from '@/components/ui/Skeleton'
import { ErrorState } from '@/components/ui/States'
import { ApiError } from '@/lib/api/client'
import { onboardingApi } from '@/lib/api/onboarding'
import type {
  ApplicantRole,
  MyApplication,
  ProducerApplication,
  ProducerApplicationIn,
} from '@/lib/api/types'
import { countries } from '@/lib/countries'
import { languageName } from '@/lib/languages'

const field =
  'bg-surface-2 border-border text-text placeholder:text-muted min-h-11 w-full rounded-[var(--radius-md)] border px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]'
const button =
  'bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center justify-center rounded-full px-6 font-semibold disabled:opacity-60'

const ROLES: { value: ApplicantRole; label: string }[] = [
  { value: 'producer', label: 'Producer' },
  { value: 'director', label: 'Director' },
  { value: 'distributor', label: 'Distributor' },
  { value: 'rights_holder', label: 'Other rights holder' },
]

// The languages most films we hear from are in; Nigerian Pidgin early among them.
const LANGUAGES = [
  'en',
  'pcm',
  'yo',
  'ha',
  'ig',
  'fr',
  'sw',
  'ar',
  'pt',
  'es',
  'hi',
  'ko',
  'ja',
  'zh',
]

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Labelled({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-text-2 text-sm font-semibold">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-muted text-xs">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const EMPTY: ProducerApplicationIn = {
  legal_name: '',
  company: '',
  applicant_role: 'producer',
  country: 'NG',
  phone: '',
  website: '',
  film_title: '',
  film_kind: 'movie',
  film_year: new Date().getFullYear(),
  film_language: 'en',
  synopsis: '',
  screener_url: '',
  rights_statement: 'own_all',
  note: '',
  confirmed: false,
}

/** The "Submit your film" application (D-101). The Studio reads it and replies by email. */
export function ApplicationForm({ onSent }: { onSent: () => void }) {
  const id = useId()
  const [d, setD] = useState<ProducerApplicationIn>(EMPTY)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const list = useMemo(() => countries(), [])
  const set = <K extends keyof ProducerApplicationIn>(k: K, v: ProducerApplicationIn[K]) =>
    setD((x) => ({ ...x, [k]: v }))
  const fields = error instanceof ApiError ? error.fieldErrors() : {}
  const general =
    error instanceof ApiError
      ? Object.keys(fields).length
        ? 'Check the fields marked below.'
        : error.message
      : error
        ? 'We couldn’t send it. Check your connection and try again.'
        : null
  return (
    <form
      aria-label="Submit your film"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        setPending(true)
        setError(null)
        onboardingApi.apply(d).then(
          () => {
            setPending(false)
            onSent()
          },
          (err: unknown) => {
            setPending(false)
            setError(err)
          },
        )
      }}
    >
      <fieldset className="flex flex-col gap-4">
        <legend className="font-display mb-1 text-lg font-bold">About you</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labelled id={`${id}-name`} label="Full legal name" error={fields.legal_name}>
            <input
              id={`${id}-name`}
              className={field}
              value={d.legal_name}
              required
              minLength={2}
              maxLength={120}
              autoComplete="name"
              onChange={(e) => set('legal_name', e.target.value)}
            />
          </Labelled>
          <Labelled id={`${id}-co`} label="Company (optional)" error={fields.company}>
            <input
              id={`${id}-co`}
              className={field}
              value={d.company}
              maxLength={120}
              autoComplete="organization"
              onChange={(e) => set('company', e.target.value)}
            />
          </Labelled>
          <Labelled id={`${id}-role`} label="Your role" error={fields.applicant_role}>
            <select
              id={`${id}-role`}
              className={field}
              value={d.applicant_role}
              onChange={(e) => set('applicant_role', e.target.value as ApplicantRole)}
            >
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </Labelled>
          <Labelled id={`${id}-country`} label="Country" error={fields.country}>
            <select
              id={`${id}-country`}
              className={field}
              value={d.country}
              onChange={(e) => set('country', e.target.value)}
            >
              {list.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Labelled>
          <Labelled
            id={`${id}-phone`}
            label="Phone (optional)"
            hint="With its country code, like +234 803 000 0000."
            error={fields.phone}
          >
            <input
              id={`${id}-phone`}
              className={field}
              type="tel"
              inputMode="tel"
              value={d.phone}
              maxLength={32}
              autoComplete="tel"
              aria-describedby={`${id}-phone-hint`}
              onChange={(e) => set('phone', e.target.value)}
            />
          </Labelled>
          <Labelled id={`${id}-web`} label="Website (optional)" error={fields.website}>
            <input
              id={`${id}-web`}
              className={field}
              type="url"
              inputMode="url"
              placeholder="https://"
              value={d.website}
              maxLength={300}
              onChange={(e) => set('website', e.target.value)}
            />
          </Labelled>
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-4">
        <legend className="font-display mb-1 text-lg font-bold">Your film</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labelled id={`${id}-film`} label="Title" error={fields.film_title}>
            <input
              id={`${id}-film`}
              className={field}
              value={d.film_title}
              required
              minLength={2}
              maxLength={120}
              onChange={(e) => set('film_title', e.target.value)}
            />
          </Labelled>
          <Labelled id={`${id}-kind`} label="Film or series" error={fields.film_kind}>
            <select
              id={`${id}-kind`}
              className={field}
              value={d.film_kind}
              onChange={(e) => set('film_kind', e.target.value === 'series' ? 'series' : 'movie')}
            >
              <option value="movie">Film</option>
              <option value="series">Series</option>
            </select>
          </Labelled>
          <Labelled id={`${id}-year`} label="Year" error={fields.film_year}>
            <input
              id={`${id}-year`}
              className={field}
              type="number"
              inputMode="numeric"
              min={1900}
              max={2100}
              required
              value={d.film_year}
              onChange={(e) => set('film_year', Number(e.target.value))}
            />
          </Labelled>
          <Labelled id={`${id}-lang`} label="Main language" error={fields.film_language}>
            <select
              id={`${id}-lang`}
              className={field}
              value={d.film_language}
              onChange={(e) => set('film_language', e.target.value)}
            >
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {languageName(l)}
                </option>
              ))}
            </select>
          </Labelled>
        </div>
        <Labelled
          id={`${id}-syn`}
          label="Synopsis"
          hint={`${d.synopsis.trim().length}/1000 characters, at least 20.`}
          error={fields.synopsis}
        >
          <textarea
            id={`${id}-syn`}
            className={`${field} min-h-28 py-2`}
            value={d.synopsis}
            required
            minLength={20}
            maxLength={1000}
            aria-describedby={`${id}-syn-hint`}
            onChange={(e) => set('synopsis', e.target.value)}
          />
        </Labelled>
        <Labelled
          id={`${id}-screener`}
          label="Screener link (optional)"
          hint="A private link where our team can watch it (Vimeo, Google Drive…). Don’t upload the film here."
          error={fields.screener_url}
        >
          <input
            id={`${id}-screener`}
            className={field}
            type="url"
            inputMode="url"
            placeholder="https://"
            value={d.screener_url}
            maxLength={300}
            aria-describedby={`${id}-screener-hint`}
            onChange={(e) => set('screener_url', e.target.value)}
          />
        </Labelled>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-text-2 mb-1 text-sm font-semibold">The rights</legend>
          {(
            [
              ['own_all', 'I own all the rights to this film.'],
              ['licensed', 'I hold a licence from the owner that lets me license it to others.'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name={`${id}-rights`}
                value={value}
                checked={d.rights_statement === value}
                onChange={() => set('rights_statement', value)}
                className="size-5 accent-[var(--accent)]"
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <Labelled id={`${id}-note`} label="Anything else (optional)" error={fields.note}>
          <textarea
            id={`${id}-note`}
            className={`${field} min-h-20 py-2`}
            value={d.note}
            maxLength={1000}
            onChange={(e) => set('note', e.target.value)}
          />
        </Labelled>
      </fieldset>
      <label className="flex min-h-11 items-start gap-3">
        <input
          type="checkbox"
          checked={d.confirmed}
          required
          onChange={(e) => set('confirmed', e.target.checked)}
          className="mt-1 size-5 shrink-0 accent-[var(--accent)]"
        />
        <span className="text-text-2">
          What I wrote is true, and I can show the rights to this film if asked.
        </span>
      </label>
      {general ? (
        <p role="alert" className="text-accent-text">
          {general}
          {error instanceof ApiError && error.code === 'EMAIL_NOT_VERIFIED' ? (
            <>
              {' '}
              <Link href="/settings" className="underline">
                Open settings
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      <button type="submit" className={`${button} self-start`} disabled={pending}>
        {pending ? 'Sending…' : 'Send application'}
      </button>
    </form>
  )
}

const STATUS: Record<ProducerApplication['status'], string> = {
  pending: 'Being read',
  approved: 'Approved',
  declined: 'Not this time',
  withdrawn: 'Withdrawn',
}

function Status({ mine, onChanged }: { mine: MyApplication; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const a = mine.application
  if (mine.is_creator) {
    return (
      <section className="bg-surface rounded-2xl p-5" aria-labelledby="sub-status">
        <h2 id="sub-status" className="font-display text-lg font-bold">
          You can submit films
        </h2>
        <p className="text-text-2 mt-1">
          Add your film in the Studio: its details, artwork and video, then accept the licence and
          send it for review.
        </p>
        <Link href="/studio/titles" className={`${button} mt-4`}>
          Open the Studio
        </Link>
      </section>
    )
  }
  if (!a) return null
  return (
    <section className="bg-surface rounded-2xl p-5" aria-labelledby="sub-status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="sub-status" className="font-display text-lg font-bold">
          {a.film_title}
        </h2>
        <span className="border-border text-text-2 rounded-full border px-3 py-1 text-xs font-semibold">
          {STATUS[a.status]}
        </span>
      </div>
      <p className="text-muted text-sm">Sent {date(a.created_at)}</p>
      {a.status === 'pending' ? (
        <>
          <p className="text-text-2 mt-2">
            Our team is reading it. We’ll email you, usually within a week.
          </p>
          <button
            type="button"
            disabled={busy}
            className="text-text-2 hover:text-text mt-2 min-h-11 font-semibold disabled:opacity-60"
            onClick={() => {
              setBusy(true)
              setFailed(false)
              onboardingApi.withdraw(a.id).then(onChanged, () => {
                setBusy(false)
                setFailed(true)
              })
            }}
          >
            {busy ? 'Withdrawing…' : 'Withdraw application'}
          </button>
          {failed ? (
            <p role="alert" className="text-accent-text text-sm">
              Couldn’t withdraw it. Try again.
            </p>
          ) : null}
        </>
      ) : null}
      {a.status === 'declined' ? (
        <p className="text-text-2 mt-2">
          {a.decline_reason || 'We can’t take this film for now.'} You can apply again with another
          film, or with more about this one.
        </p>
      ) : null}
    </section>
  )
}

function useMine() {
  const [data, setData] = useState<MyApplication | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    onboardingApi.mine().then(
      (r) => {
        if (!live) return
        setData(r)
        setFailed(false)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [tick])
  return { data, failed, reload: useCallback(() => setTick((t) => t + 1), []) }
}

function Signed() {
  const { data, failed, reload } = useMine()
  const [sent, setSent] = useState(false)
  if (failed) return <ErrorState title="Your application didn’t load" onRetry={reload} />
  if (!data) return <Skeleton className="h-64 rounded-2xl" />
  return (
    <>
      {sent ? (
        <p role="status" className="bg-surface text-text rounded-2xl p-4">
          Thank you. We’ve got your application and will email you.
        </p>
      ) : null}
      <Status mine={data} onChanged={reload} />
      {data.can_apply ? (
        <section className="bg-surface rounded-2xl p-5">
          <ApplicationForm
            onSent={() => {
              setSent(true)
              reload()
            }}
          />
        </section>
      ) : null}
    </>
  )
}

/** "Submit your film": the open call for producers and rights holders (D-101). */
export function SubmitFilm() {
  return (
    <div className="page-gutter mx-auto flex max-w-2xl flex-col gap-6 pt-(--nav-height) pb-16">
      <header className="pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Submit your film</h1>
        <p className="text-text-2 mt-2">
          Made a film or a series? Tell us about it. If it’s a fit, you’ll get a Studio account to
          upload it, and a non-exclusive licence to accept online: you keep every other right.
        </p>
        <ul className="text-text-2 mt-4 flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>You need to own the film, or hold a licence that lets you license it.</li>
          <li>Its music must be cleared, and everyone in it must have agreed to appear.</li>
          <li>We reply by email, usually within a week.</li>
        </ul>
      </header>
      <SignInGate
        next="/submit"
        title="Applications are for accounts"
        description="Create a free account or sign in, then tell us about your film."
      >
        <Signed />
      </SignInGate>
    </div>
  )
}

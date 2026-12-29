'use client'

import { useMemo, useState } from 'react'

import { onboardingApi } from '@/lib/api/onboarding'
import type {
  AcceptanceIn,
  LicenceAcceptance,
  MusicBasis,
  MusicTrack,
  RevenueTerms,
  StudioTitle,
  TitleAgreement,
} from '@/lib/api/types'
import { countries as allCountries, countryName } from '@/lib/countries'

import { btn, errorText, Field, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

const MUSIC: { value: MusicBasis; label: string }[] = [
  { value: 'original', label: 'All the music is original to the film (written for it).' },
  { value: 'licensed', label: 'All the music is licensed from others.' },
  { value: 'mixed', label: 'Some is original, some is licensed.' },
  { value: 'none', label: 'The film has no music.' },
]

const OPTIONAL: { key: 'downloads' | 'clips' | 'guest_playback' | 'translation'; label: string }[] =
  [
    { key: 'downloads', label: 'Offline downloads (protected, they expire)' },
    { key: 'clips', label: 'Short clips viewers can share (up to 60 s)' },
    { key: 'guest_playback', label: 'Playback without an account' },
    { key: 'translation', label: 'Subtitle translation into other languages' },
  ]

const when = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

/** A calendar day (YYYY-MM-DD) as words, read as that day wherever the browser is. */
const day = (d: string) => when(`${d}T12:00:00Z`)

/** The revenue share offered, shown before the producer accepts (D-105). */
function Terms({ terms, own }: { terms: RevenueTerms; own: boolean }) {
  return (
    <section
      aria-label="Revenue share"
      className="border-border bg-surface-2 flex flex-col gap-1 rounded-2xl border p-4"
    >
      <h3 className="font-semibold">Revenue share</h3>
      <p className="text-sm">
        <span className="font-display text-gold-text text-2xl font-semibold">
          {terms.share_pct}%
        </span>{' '}
        of the net revenue attributed to this title, paid to {own ? 'you' : 'the producer'}, from{' '}
        {terms.effective_from
          ? `${day(terms.effective_from)} (or the day of acceptance, if later)`
          : 'the day the licence is accepted'}
        .
      </p>
      <p className="text-muted text-xs">
        {terms.default ? 'Our standard share. ' : 'Set for this title by our team. '}
        It goes into the Schedule of the licence and is recorded with your acceptance.
      </p>
    </section>
  )
}

/** Editors set the share and its start before the producer accepts (D-105). */
function TermsEditor({
  t,
  terms,
  onSaved,
}: {
  t: StudioTitle
  terms: RevenueTerms
  onSaved: (a: TitleAgreement) => void
}) {
  const [share, setShare] = useState(String(terms.share_pct))
  const [from, setFrom] = useState(terms.effective_from ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  return (
    <form
      aria-label="Revenue terms"
      className="bg-surface-2 flex flex-col gap-3 rounded-2xl p-4"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setMsg(null)
        onboardingApi
          .setTerms(t.id, { share_pct: Number(share), effective_from: from || null })
          .then(
            (a) => {
              setBusy(false)
              setMsg({
                kind: 'ok',
                text: 'Terms saved. The producer accepts them with the licence.',
              })
              onSaved(a)
            },
            (err: unknown) => {
              setBusy(false)
              setMsg({ kind: 'error', text: errorText(err) })
            },
          )
      }}
    >
      <h3 className="font-semibold">Revenue terms (editors)</h3>
      <p className="text-text-2 text-sm">
        Change these before the producer accepts. A change after an acceptance asks them to accept
        again.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Producer share (%)" hint="0 to 100, up to two decimal places.">
          <input
            className={input}
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step={0.01}
            required
            value={share}
            onChange={(e) => setShare(e.target.value)}
          />
        </Field>
        <Field label="Effective from" hint="Empty: the day the producer accepts.">
          <input
            className={input}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </Field>
      </div>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      <button type="submit" className={`${primary} self-start`} disabled={busy}>
        {busy ? 'Saving…' : 'Save terms'}
      </button>
    </form>
  )
}

function Placeholder({ notice }: { notice: string }) {
  return (
    <p
      role="note"
      className="border-gold bg-gold/10 text-gold-text rounded-2xl border p-3 text-sm font-semibold"
    >
      {notice}
    </p>
  )
}

function Accepted({ a, status }: { a: LicenceAcceptance; status: TitleAgreement['status'] }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-4" aria-label="Accepted">
      <p className="font-semibold">
        {status === 'current'
          ? `Accepted on ${when(a.accepted_at)}`
          : `You accepted an earlier version on ${when(a.accepted_at)}. The text or the revenue terms have changed: read and accept the new licence below.`}
      </p>
      <p className="text-text-2 text-sm">
        {a.licensor}, accepted by {a.signer_name} ({a.signer_capacity}) ·{' '}
        {a.territory_mode === 'worldwide'
          ? 'Worldwide'
          : a.territories.map((c) => countryName(c)).join(', ')}{' '}
        · until {when(a.ends_at)}
      </p>
      <p className="text-text-2 text-sm">
        Revenue share {a.revenue_share_pct}% from {day(a.revenue_effective_from)}
      </p>
      <p className="text-muted text-xs break-all">
        Version {a.agreement_version} · SHA-256 {a.text_sha256}
      </p>
      <button type="button" className={`${btn} self-start`} onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide the text you accepted' : 'Show the text you accepted'}
      </button>
      {open ? (
        <pre className="bg-surface max-h-96 overflow-auto rounded-xl p-3 text-xs whitespace-pre-wrap">
          {a.text}
        </pre>
      ) : null}
    </section>
  )
}

function blank(t: StudioTitle, a: TitleAgreement): AcceptanceIn {
  const last = a.acceptance
  return {
    agreement_version: a.agreement.version,
    revenue_share_pct: a.terms.share_pct,
    effective_from: a.terms.effective_from,
    licensor: last?.licensor ?? t.rights.owner ?? '',
    signer_name: last?.signer_name ?? '',
    signer_capacity: last?.signer_capacity ?? '',
    territory_mode: last?.territory_mode ?? 'worldwide',
    territories: last?.territories ?? [],
    term_years: last?.term_years ?? 2,
    downloads: last?.downloads ?? false,
    clips: last?.clips ?? false,
    guest_playback: last?.guest_playback ?? false,
    translation: last?.translation ?? true,
    music_basis: last?.music_basis ?? 'original',
    music_tracks: last?.music_tracks ?? [],
    music_confirmed: false,
    cast_consent: false,
    minors: last?.minors ?? false,
    guardian_consent: false,
    authorised: false,
  }
}

function AcceptForm({
  t,
  agreement,
  onAccepted,
}: {
  t: StudioTitle
  agreement: TitleAgreement
  onAccepted: (a: TitleAgreement) => void
}) {
  const countries = useMemo(() => allCountries(), [])
  const [d, setD] = useState(() => blank(t, agreement))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof AcceptanceIn>(k: K, v: AcceptanceIn[K]) =>
    setD((x) => ({ ...x, [k]: v }))
  const needsTracks = d.music_basis === 'licensed' || d.music_basis === 'mixed'
  const setTrack = (i: number, c: Partial<MusicTrack>) =>
    set(
      'music_tracks',
      d.music_tracks.map((x, j) => (j === i ? { ...x, ...c } : x)),
    )
  return (
    <form
      className="flex flex-col gap-4"
      aria-label="Accept the licence"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setError('')
        const body: AcceptanceIn = {
          ...d,
          // The terms on screen: an editor's change since is refused (AGREEMENT_CHANGED).
          revenue_share_pct: agreement.terms.share_pct,
          effective_from: agreement.terms.effective_from,
          territories: d.territory_mode === 'countries' ? d.territories : [],
          music_tracks: needsTracks ? d.music_tracks : [],
          guardian_consent: d.minors && d.guardian_consent,
        }
        onboardingApi.accept(t.id, body).then(
          (a) => {
            setBusy(false)
            onAccepted(a)
          },
          (err: unknown) => {
            setBusy(false)
            setError(errorText(err))
          },
        )
      }}
    >
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 font-semibold">Who is granting it</legend>
        <Field label="Licensor" hint="The person or company that owns the rights.">
          <input
            className={input}
            value={d.licensor}
            required
            minLength={2}
            maxLength={160}
            onChange={(e) => set('licensor', e.target.value)}
          />
        </Field>
        <Field label="Your full name">
          <input
            className={input}
            value={d.signer_name}
            required
            minLength={2}
            maxLength={120}
            autoComplete="name"
            onChange={(e) => set('signer_name', e.target.value)}
          />
        </Field>
        <Field label="Your role" hint="For example: Producer, Director of the company.">
          <input
            className={input}
            value={d.signer_capacity}
            required
            minLength={2}
            maxLength={120}
            onChange={(e) => set('signer_capacity', e.target.value)}
          />
        </Field>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 font-semibold">Where and how long</legend>
        <div className="flex flex-wrap gap-4">
          {(
            [
              ['worldwide', 'Worldwide'],
              ['countries', 'Only these countries'],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name="territory"
                checked={d.territory_mode === v}
                onChange={() => set('territory_mode', v)}
                className="accent-accent size-4"
              />
              {label}
            </label>
          ))}
        </div>
        {d.territory_mode === 'countries' ? (
          <Field label="Countries" hint="Hold Ctrl or ⌘ to choose several.">
            <select
              multiple
              className={`${input} h-40 py-2`}
              value={d.territories}
              onChange={(e) =>
                set(
                  'territories',
                  [...e.target.selectedOptions].map((o) => o.value),
                )
              }
            >
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label="Term (years)">
          <select
            className={`${input} sm:w-40`}
            value={d.term_years}
            onChange={(e) => set('term_years', Number(e.target.value))}
          >
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} year{n === 1 ? '' : 's'}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-2 font-semibold">Optional rights (tick only what you allow)</legend>
        {OPTIONAL.map((o) => (
          <label key={o.key} className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={d[o.key]}
              onChange={(e) => set(o.key, e.target.checked)}
              className="accent-accent size-4"
            />
            {o.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">Music</legend>
        {MUSIC.map((m) => (
          <label key={m.value} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="music"
              checked={d.music_basis === m.value}
              onChange={() => {
                set('music_basis', m.value)
                if ((m.value === 'licensed' || m.value === 'mixed') && d.music_tracks.length === 0)
                  set('music_tracks', [{ title: '', rights_holder: '', licence: '' }])
              }}
              className="accent-accent size-4"
            />
            {m.label}
          </label>
        ))}
        {needsTracks ? (
          <div className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-3">
            <p className="text-text-2 text-sm">
              List each licensed track. Keep the licences: we may ask to see them.
            </p>
            {d.music_tracks.map((m, i) => (
              <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                <Field label={`Track ${i + 1} title`}>
                  <input
                    className={input}
                    value={m.title}
                    required
                    maxLength={160}
                    onChange={(e) => setTrack(i, { title: e.target.value })}
                  />
                </Field>
                <Field label="Rights holder">
                  <input
                    className={input}
                    value={m.rights_holder}
                    required
                    maxLength={160}
                    onChange={(e) => setTrack(i, { rights_holder: e.target.value })}
                  />
                </Field>
                <Field label="Licence (optional)" hint="Its number or a short description.">
                  <input
                    className={input}
                    value={m.licence}
                    maxLength={200}
                    onChange={(e) => setTrack(i, { licence: e.target.value })}
                  />
                </Field>
                <button
                  type="button"
                  className={btn}
                  aria-label={`Remove track ${i + 1}`}
                  onClick={() =>
                    set(
                      'music_tracks',
                      d.music_tracks.filter((_, j) => j !== i),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            {d.music_tracks.length < 100 ? (
              <button
                type="button"
                className={`${btn} self-start`}
                onClick={() =>
                  set('music_tracks', [
                    ...d.music_tracks,
                    { title: '', rights_holder: '', licence: '' },
                  ])
                }
              >
                Add a track
              </button>
            ) : null}
          </div>
        ) : null}
        <label className="flex min-h-11 items-start gap-2">
          <input
            type="checkbox"
            required
            checked={d.music_confirmed}
            onChange={(e) => set('music_confirmed', e.target.checked)}
            className="accent-accent mt-1 size-4 shrink-0"
          />
          The music is cleared for streaming in the territory above, as declared.
        </label>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">Cast and crew</legend>
        <label className="flex min-h-11 items-start gap-2">
          <input
            type="checkbox"
            required
            checked={d.cast_consent}
            onChange={(e) => set('cast_consent', e.target.checked)}
            className="accent-accent mt-1 size-4 shrink-0"
          />
          Every identifiable person in the film agreed in writing to appear in it and to its
          distribution.
        </label>
        <label className="flex min-h-11 items-start gap-2">
          <input
            type="checkbox"
            checked={d.minors}
            onChange={(e) => set('minors', e.target.checked)}
            className="accent-accent mt-1 size-4 shrink-0"
          />
          Someone under 18 appears in the film.
        </label>
        {d.minors ? (
          <label className="flex min-h-11 items-start gap-2 pl-6">
            <input
              type="checkbox"
              required
              checked={d.guardian_consent}
              onChange={(e) => set('guardian_consent', e.target.checked)}
              className="accent-accent mt-1 size-4 shrink-0"
            />
            I hold a parent’s or guardian’s written consent for each of them.
          </label>
        ) : null}
      </fieldset>
      <label className="flex min-h-11 items-start gap-2">
        <input
          type="checkbox"
          required
          checked={d.authorised}
          onChange={(e) => set('authorised', e.target.checked)}
          className="accent-accent mt-1 size-4 shrink-0"
        />
        I am the licensor, or authorised to act for them. Typing my name and accepting is my
        signature.
      </label>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <button type="submit" className={`${primary} self-start`} disabled={busy}>
        {busy ? 'Accepting…' : 'Accept the licence'}
      </button>
    </form>
  )
}

/** The online non-exclusive licence for a producer's own title (D-102, D-103). */
export default function LicenceTab({ t, onAccepted }: { t: StudioTitle; onAccepted: () => void }) {
  const data = useLoad(() => onboardingApi.titleAgreement(t.id), t.id)
  const [ok, setOk] = useState(false)
  const own = useMemo(() => t.submitted_by !== null, [t.submitted_by])
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  const a = data.data
  const open = t.status === 'draft' || t.status === 'in_review'
  return (
    <section aria-labelledby="lic-h" className="bg-surface flex flex-col gap-4 rounded-3xl p-4">
      <h2 id="lic-h" className="font-display text-lg font-semibold">
        Licence
      </h2>
      {!a.required ? (
        <p className="text-text-2 text-sm">
          This title was added by our team: its licence is recorded in Rights.
        </p>
      ) : (
        <>
          <p className="text-text-2 text-sm">
            A non-exclusive licence: {own ? 'you keep' : 'the producer keeps'} every other right in
            the film and can license it to anyone else. Accept it before sending the title for
            review.
          </p>
          {a.agreement.placeholder ? <Placeholder notice={a.agreement.notice} /> : null}
          {ok ? (
            <Notice kind="ok">Licence accepted. You can send the title for review.</Notice>
          ) : null}
          {a.acceptance ? <Accepted a={a.acceptance} status={a.status} /> : null}
          {a.terms.can_edit ? (
            <TermsEditor t={t} terms={a.terms} onSaved={(next) => data.set(next)} />
          ) : null}
          {a.status !== 'current' || !a.acceptance ? (
            <>
              <article className="bg-surface-2 rounded-2xl p-4">
                <h3 className="font-semibold">
                  {a.agreement.heading}{' '}
                  <span className="text-muted text-xs font-normal">({a.agreement.version})</span>
                </h3>
                <pre className="text-text-2 mt-2 max-h-96 overflow-auto font-sans text-sm whitespace-pre-wrap">
                  {a.agreement.body}
                </pre>
              </article>
              <Terms terms={a.terms} own={own} />
              {open ? (
                <AcceptForm
                  t={t}
                  agreement={a}
                  onAccepted={(next) => {
                    data.set(next)
                    setOk(true)
                    onAccepted()
                  }}
                />
              ) : (
                <p className="text-text-2 text-sm">The licence can change only before release.</p>
              )}
            </>
          ) : null}
        </>
      )}
    </section>
  )
}

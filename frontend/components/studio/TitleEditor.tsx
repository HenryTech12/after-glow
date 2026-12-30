'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { lazy, Suspense, useState } from 'react'

import { api } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import type { Facets, StudioTitle } from '@/lib/api/types'

import { EpisodeVideos } from './EpisodeVideos'
import { RightsEditor } from './RightsEditor'
import { SubtitleEditor } from './SubtitleEditor'
import { UploadPanel } from './UploadPanel'
import {
  btn,
  can,
  errorText,
  Field,
  fromClock,
  input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  StatusBadge,
  toClock,
  useLoad,
  useRoles,
} from './kit'

const TABS = [
  'Details',
  'Credits',
  'Artwork',
  'Video',
  'Subtitles',
  'Rights',
  'Licence',
  'Premiere',
  'Protection',
  'Publish',
] as const
type Tab = (typeof TABS)[number]
const AGE_RATINGS = ['All', '10+', '13+', '16+', '18+']
const list = (v: string) =>
  v
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export type Save = (patch: Partial<StudioTitle>) => Promise<void>

// The art generator loads only with this tab.
const Artwork = lazy(() => import('./ArtworkTab'))
const Licence = lazy(() => import('./LicenceTab'))
const PremiereTab = lazy(() => import('./PremiereTab'))
const ProtectionTab = lazy(() => import('./ProtectionTab'))

function Details({
  t,
  facets,
  editable,
  save,
}: {
  t: StudioTitle
  facets: Facets
  editable: boolean
  save: Save
}) {
  const [d, setD] = useState(t)
  const [marks, setMarks] = useState({
    intro0: toClock(t.markers.intro?.[0]),
    intro1: toClock(t.markers.intro?.[1]),
    recap0: toClock(t.markers.recap?.[0]),
    recap1: toClock(t.markers.recap?.[1]),
    credits: toClock(t.markers.credits_start),
  })
  const [local, setLocal] = useState<string | null>(null)
  const pair = (a: string, b: string): [number, number] | null | 'bad' => {
    const x = fromClock(a)
    const y = fromClock(b)
    if (x === null && y === null) return null
    if (x === null || y === null || Number.isNaN(x) || Number.isNaN(y)) return 'bad'
    return [x, y]
  }
  const submit = async () => {
    setLocal(null)
    const intro = pair(marks.intro0, marks.intro1)
    const recap = pair(marks.recap0, marks.recap1)
    const credits = fromClock(marks.credits)
    if (intro === 'bad' || recap === 'bad' || Number.isNaN(credits)) {
      setLocal('Write markers as m:ss, with both a start and an end.')
      return
    }
    await save({
      title: d.title,
      year: d.year,
      runtime_min: d.runtime_min,
      age_rating: d.age_rating,
      tagline: d.tagline,
      synopsis: d.synopsis,
      genres: d.genres,
      country: d.country,
      original_language: d.original_language,
      audio_languages: d.audio_languages,
      subtitle_languages: d.subtitle_languages,
      markers: { intro, recap, credits_start: credits },
      // The still is set on its own (Artwork tab); only the editable fields go here.
      seasons: d.seasons.map((se) => ({
        ...se,
        episodes: se.episodes.map((e) => {
          const out = { ...e }
          delete out.still
          return out
        }),
      })),
    })
  }
  const addEpisode = (si: number) =>
    setD((x) => ({
      ...x,
      seasons: x.seasons.map((s, i) =>
        i === si
          ? {
              ...s,
              episodes: [
                ...s.episodes,
                {
                  id: `ep_${crypto.randomUUID().slice(0, 8)}`,
                  number: s.episodes.length + 1,
                  title: '',
                  runtime_min: 45,
                  synopsis: '',
                },
              ],
            }
          : s,
      ),
    }))
  const setEpisode = (
    si: number,
    ei: number,
    c: { title?: string; runtime_min?: number; synopsis?: string },
  ) =>
    setD((x) => ({
      ...x,
      seasons: x.seasons.map((s, i) =>
        i === si
          ? { ...s, episodes: s.episodes.map((e, j) => (j === ei ? { ...e, ...c } : e)) }
          : s,
      ),
    }))
  return (
    <form
      className="bg-surface flex flex-col gap-4 rounded-3xl p-4"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <fieldset disabled={!editable} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title">
            <input
              value={d.title}
              onChange={(e) => setD({ ...d, title: e.target.value })}
              className={input}
            />
          </Field>
          <Field label="Tagline">
            <input
              value={d.tagline}
              onChange={(e) => setD({ ...d, tagline: e.target.value })}
              className={input}
            />
          </Field>
          <Field label="Year">
            <input
              type="number"
              value={d.year}
              onChange={(e) => setD({ ...d, year: Number(e.target.value) })}
              className={input}
            />
          </Field>
          <Field label="Running time (minutes)">
            <input
              type="number"
              value={d.runtime_min}
              onChange={(e) => setD({ ...d, runtime_min: Number(e.target.value) })}
              className={input}
            />
          </Field>
          <Field label="Age rating">
            <select
              value={d.age_rating}
              onChange={(e) => setD({ ...d, age_rating: e.target.value })}
              className={input}
            >
              {AGE_RATINGS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </Field>
          <Field label="Country">
            <select
              value={d.country}
              onChange={(e) => setD({ ...d, country: e.target.value })}
              className={input}
            >
              {facets.countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Original language">
            <select
              value={d.original_language}
              onChange={(e) => setD({ ...d, original_language: e.target.value })}
              className={input}
            >
              {facets.languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Audio languages" hint="Language codes, separated by commas (en, yo, ko).">
            <input
              value={d.audio_languages.join(', ')}
              onChange={(e) => setD({ ...d, audio_languages: list(e.target.value) })}
              className={input}
            />
          </Field>
          <Field label="Official subtitle languages" hint="Language codes, separated by commas.">
            <input
              value={d.subtitle_languages.join(', ')}
              onChange={(e) => setD({ ...d, subtitle_languages: list(e.target.value) })}
              className={input}
            />
          </Field>
        </div>
        <Field label="Synopsis" hint={`${d.synopsis.length} / 1,000. No spoilers.`}>
          <textarea
            rows={4}
            value={d.synopsis}
            onChange={(e) => setD({ ...d, synopsis: e.target.value })}
            className={`${input} py-2`}
          />
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Genres</legend>
          <div className="flex flex-wrap gap-2">
            {facets.genres.map((g) => {
              const on = d.genres.includes(g.slug)
              return (
                <label
                  key={g.slug}
                  className={`flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm ${on ? 'border-accent bg-accent/15' : 'border-border'}`}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      setD({
                        ...d,
                        genres: on ? d.genres.filter((x) => x !== g.slug) : [...d.genres, g.slug],
                      })
                    }
                    className="accent-accent size-4"
                  />
                  {g.name}
                </label>
              )
            })}
          </div>
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-5">
          <legend className="mb-2 text-sm font-medium">
            Markers (m:ss) for Skip intro, Skip recap and the credits
          </legend>
          {(
            [
              ['intro0', 'Intro starts'],
              ['intro1', 'Intro ends'],
              ['recap0', 'Recap starts'],
              ['recap1', 'Recap ends'],
              ['credits', 'Credits start'],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <input
                value={marks[k]}
                onChange={(e) => setMarks({ ...marks, [k]: e.target.value })}
                placeholder="m:ss"
                className={input}
              />
            </Field>
          ))}
        </fieldset>
        {d.kind === 'series' && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">Seasons and episodes</legend>
            {d.seasons.map((s, si) => (
              <div key={s.number} className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-3">
                <p className="font-semibold">Season {s.number}</p>
                {s.episodes.map((e, ei) => (
                  <div key={e.id} className="grid grid-cols-[3rem_1fr_7rem] items-end gap-2">
                    <span className="text-text-2 pb-3 text-sm">E{e.number}</span>
                    <Field label={`Episode ${e.number} title`}>
                      <input
                        value={e.title}
                        onChange={(ev) => setEpisode(si, ei, { title: ev.target.value })}
                        className={input}
                      />
                    </Field>
                    <Field label="Minutes">
                      <input
                        type="number"
                        value={e.runtime_min}
                        onChange={(ev) =>
                          setEpisode(si, ei, { runtime_min: Number(ev.target.value) })
                        }
                        className={input}
                      />
                    </Field>
                    <div className="col-span-2 col-start-2">
                      <Field
                        label={`Episode ${e.number} synopsis`}
                        hint={`${(e.synopsis ?? '').length}/600. No spoilers past this episode.`}
                      >
                        <textarea
                          value={e.synopsis ?? ''}
                          maxLength={600}
                          onChange={(ev) => setEpisode(si, ei, { synopsis: ev.target.value })}
                          className={`${input} min-h-16 py-2`}
                        />
                      </Field>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => addEpisode(si)}
                  className={`${btn} self-start`}
                >
                  Add episode
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setD((x) => ({
                  ...x,
                  seasons: [...x.seasons, { number: x.seasons.length + 1, episodes: [] }],
                }))
              }
              className={`${btn} self-start`}
            >
              Add season
            </button>
          </fieldset>
        )}
        {editable && (
          <button type="submit" className={`${primary} self-start`}>
            Save details
          </button>
        )}
      </fieldset>
      {local && <Notice kind="error">{local}</Notice>}
    </form>
  )
}

function Credits({ t, editable, save }: { t: StudioTitle; editable: boolean; save: Save }) {
  const [cast, setCast] = useState(t.cast)
  const [crew, setCrew] = useState(t.crew)
  const block = (
    label: string,
    rows: typeof cast,
    set: (r: typeof cast) => void,
    rolePh: string,
  ) => (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-semibold">{label}</legend>
      {rows.map((p, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <Field label="Name">
            <input
              value={p.name}
              onChange={(e) =>
                set(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
              }
              className={input}
            />
          </Field>
          <Field label={rolePh}>
            <input
              value={p.role}
              onChange={(e) =>
                set(rows.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))
              }
              className={input}
            />
          </Field>
          {editable && (
            <button
              type="button"
              aria-label={`Remove ${p.name || 'credit'}`}
              onClick={() => set(rows.filter((_, j) => j !== i))}
              className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
            >
              Remove
            </button>
          )}
        </div>
      ))}
      {editable && (
        <button
          type="button"
          onClick={() => set([...rows, { name: '', role: '' }])}
          className={`${btn} self-start`}
        >
          Add {label === 'Cast' ? 'cast member' : 'crew member'}
        </button>
      )}
    </fieldset>
  )
  return (
    <form
      className="bg-surface flex flex-col gap-5 rounded-3xl p-4"
      onSubmit={(e) => {
        e.preventDefault()
        void save({ cast, crew })
      }}
    >
      <fieldset disabled={!editable} className="flex flex-col gap-5">
        {block('Cast', cast, setCast, 'Character')}
        {block('Crew', crew, setCrew, 'Job')}
        {editable && (
          <button type="submit" className={`${primary} self-start`}>
            Save credits
          </button>
        )}
      </fieldset>
    </form>
  )
}

function Publish({
  t,
  onChange,
  onLicence,
}: {
  t: StudioTitle
  onChange: (t: StudioTitle) => void
  onLicence: () => void
}) {
  const roles = useRoles()
  const router = useRouter()
  const editor = can(roles, 'editor')
  const own = roles.includes('creator') && t.submitted_by !== null
  const [when, setWhen] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const act = async (body: Parameters<typeof studioApi.status>[1], ok: string) => {
    setMsg(null)
    try {
      onChange(await studioApi.status(t.id, body))
      setMsg({ kind: 'ok', text: ok })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    }
  }
  return (
    <section aria-labelledby="pub-h" className="bg-surface flex flex-col gap-4 rounded-3xl p-4">
      <h2 id="pub-h" className="font-display text-lg font-semibold">
        Preview, review and publish
      </h2>
      <div className="bg-surface-2 flex flex-col gap-1 rounded-2xl p-4">
        <p className="text-text-2 text-xs tracking-wide uppercase">Preview</p>
        <p className="font-display text-xl font-bold">{t.title}</p>
        {t.tagline && <p className="text-gold-text text-sm">{t.tagline}</p>}
        <p className="text-text-2 text-sm">
          {t.year} · {t.runtime_min} min · {t.age_rating}
        </p>
        <p className="text-sm">{t.synopsis || 'No synopsis yet.'}</p>
        {t.created_by === 'seed' && (
          <Link href={`/title/${t.slug}`} className="text-text-2 mt-2 text-sm underline">
            Open the public title page
          </Link>
        )}
      </div>
      <p className="flex items-center gap-2 text-sm">
        Status: <StatusBadge status={t.status} />
        {t.status === 'scheduled' && t.publish_at && (
          <span>for {new Date(t.publish_at).toLocaleString('en-GB')}</span>
        )}
      </p>
      {t.review_note && (
        <p className="bg-gold/10 rounded-xl p-3 text-sm">
          <strong>Review note:</strong> {t.review_note}
        </p>
      )}
      {t.submitted_by !== null && t.agreement !== 'current' && t.status === 'draft' && (
        <div className="bg-gold/10 flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-sm">
          <p>
            {t.agreement === 'outdated'
              ? 'The licence text has changed since it was accepted. Accept the new version before review.'
              : 'A producer’s title goes to review only with its licence accepted.'}
          </p>
          {own && (
            <button type="button" onClick={onLicence} className={btn}>
              Open the licence
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {t.status === 'draft' && (own || editor) && (
          <button
            type="button"
            onClick={() => void act({ status: 'in_review' }, 'Sent for review.')}
            className={own && !editor ? primary : btn}
          >
            Submit for review
          </button>
        )}
        {t.status === 'in_review' && own && !editor && (
          <button
            type="button"
            onClick={() => void act({ status: 'draft' }, 'Withdrawn to draft.')}
            className={btn}
          >
            Withdraw
          </button>
        )}
        {editor && t.status !== 'published' && (
          <button
            type="button"
            onClick={() => void act({ status: 'published' }, 'Published.')}
            className={primary}
          >
            Publish now
          </button>
        )}
        {editor && t.status === 'published' && (
          <button
            type="button"
            onClick={() => void act({ status: 'draft' }, 'Unpublished to draft.')}
            className={btn}
          >
            Unpublish
          </button>
        )}
      </div>
      {editor && t.status !== 'published' && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Schedule for">
            <input
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              className={input}
            />
          </Field>
          <button
            type="button"
            disabled={!when}
            onClick={() =>
              void act(
                { status: 'scheduled', publish_at: new Date(when).toISOString() },
                'Scheduled.',
              )
            }
            className={btn}
          >
            Schedule
          </button>
        </div>
      )}
      {editor && t.status === 'in_review' && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Note to the creator">
            <input value={note} onChange={(e) => setNote(e.target.value)} className={input} />
          </Field>
          <button
            type="button"
            onClick={() => void act({ status: 'draft', note }, 'Sent back with your note.')}
            className={btn}
          >
            Send back
          </button>
        </div>
      )}
      {t.status !== 'published' && (t.submitted_by === null ? editor : own || editor) && (
        <button
          type="button"
          onClick={async () => {
            if (!window.confirm(`Delete “${t.title}”? This cannot be undone.`)) return
            try {
              await studioApi.remove(t.id)
              router.push('/studio/titles')
            } catch (err) {
              setMsg({ kind: 'error', text: errorText(err) })
            }
          }}
          className="text-accent-text min-h-11 self-start text-sm underline"
        >
          Delete title
        </button>
      )}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </section>
  )
}

/** The metadata, video, subtitles, rights and publishing of one title (spec 8.16). */
export function TitleEditor({ id }: { id: string }) {
  const roles = useRoles()
  const [tab, setTab] = useState<Tab>('Details')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const data = useLoad(() => Promise.all([studioApi.title(id), api.facets()]), id)
  if (data.error) return <LoadError message={data.error} onRetry={data.reload} />
  if (!data.data) return <Loading />
  const [t, facets] = data.data
  const editable =
    can(roles, 'editor') ||
    (roles.includes('creator') &&
      t.submitted_by !== null &&
      (t.status === 'draft' || t.status === 'in_review'))
  const update = (next: StudioTitle) => data.set([next, facets])
  const save: Save = async (patch) => {
    setMsg(null)
    try {
      update(await studioApi.update(t.id, patch))
      setMsg({ kind: 'ok', text: 'Saved.' })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    }
  }
  const countries = [...facets.countries]
  for (const code of t.rights.territories)
    if (!countries.some((c) => c.code === code)) countries.push({ code, name: code })
  return (
    <>
      <PageHeader
        title={t.title}
        description={`${t.kind === 'series' ? 'Series' : 'Film'} · ${t.slug}`}
        actions={
          <Link href="/studio/titles" className={btn}>
            All titles
          </Link>
        }
      />
      <div role="tablist" aria-label="Title sections" className="flex gap-1 overflow-x-auto">
        {TABS.filter(
          (x) =>
            (x !== 'Licence' || t.submitted_by !== null) &&
            (x !== 'Premiere' || can(roles, 'editor')) &&
            (x !== 'Protection' || can(roles, 'editor', 'creator')),
        ).map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            onClick={() => {
              setTab(x)
              setMsg(null)
            }}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-medium ${tab === x ? 'bg-accent' : 'hover:bg-white/10'}`}
          >
            {x}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={tab} className="flex flex-col gap-3">
        {tab === 'Details' && (
          <Details key={t.updated_at} t={t} facets={facets} editable={editable} save={save} />
        )}
        {tab === 'Credits' && <Credits key={t.updated_at} t={t} editable={editable} save={save} />}
        {tab === 'Artwork' && (
          <Suspense fallback={<Loading />}>
            <Artwork
              key={t.updated_at}
              t={t}
              editable={editable}
              save={save}
              reload={() => data.reload()}
            />
          </Suspense>
        )}
        {tab === 'Video' &&
          (t.kind === 'series' ? (
            <EpisodeVideos
              t={t}
              editable={editable}
              releasable={
                t.status === 'published' || t.status === 'scheduled'
                  ? can(roles, 'editor')
                  : editable
              }
              onChange={(n) => {
                update(n)
                setMsg({ kind: 'ok', text: 'Saved.' })
              }}
              reload={() => data.reload()}
            />
          ) : (
            <UploadPanel title={t} editable={editable} onJob={() => data.reload()} />
          ))}
        {tab === 'Subtitles' && <SubtitleEditor title={t} editable={editable} />}
        {tab === 'Rights' && (
          <RightsEditor
            key={t.updated_at}
            title={t}
            countries={countries}
            editable={can(roles, 'editor')}
            onSaved={(n) => {
              update(n)
              setMsg({ kind: 'ok', text: 'Rights saved.' })
            }}
          />
        )}
        {tab === 'Licence' && (
          <Suspense fallback={<Loading />}>
            <Licence t={t} onAccepted={() => data.reload()} />
          </Suspense>
        )}
        {tab === 'Premiere' && (
          <Suspense fallback={<Loading />}>
            <PremiereTab t={t} />
          </Suspense>
        )}
        {tab === 'Protection' && (
          <Suspense fallback={<Loading />}>
            <ProtectionTab t={t} />
          </Suspense>
        )}
        {tab === 'Publish' && (
          <Publish t={t} onChange={update} onLicence={() => setTab('Licence')} />
        )}
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      </div>
    </>
  )
}

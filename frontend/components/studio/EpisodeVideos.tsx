'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { EpisodeStatus, StudioEpisode, StudioTitle } from '@/lib/api/types'
import { formatRelease } from '@/lib/catalogue'

import { UploadPanel } from './UploadPanel'
import { btn, errorText, Field, fromClock, input, Notice, primary, toClock } from './kit'

const VIDEO_LABEL = {
  none: 'No video yet',
  processing: 'Processing',
  failed: 'Processing failed',
  ready: 'Video ready',
} as const

function releaseLabel(e: StudioEpisode): string {
  if (e.status === 'published') return 'Out'
  if (e.status === 'scheduled' && e.publish_at) return `Comes out ${formatRelease(e.publish_at)}`
  return 'Draft: hidden from viewers'
}

/** "2026-01-03T20:00" in the editor's own time, for a datetime-local input. */
function localInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function Release({
  t,
  e,
  allowed,
  onChange,
}: {
  t: StudioTitle
  e: StudioEpisode
  allowed: boolean
  onChange: (next: StudioTitle) => void
}) {
  const [status, setStatus] = useState<EpisodeStatus>(e.status ?? 'draft')
  const [at, setAt] = useState(localInput(e.publish_at))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ready = e.video === 'ready'
  const submit = async () => {
    setError(null)
    if (status === 'scheduled' && !at) return setError('Choose when it comes out.')
    setBusy(true)
    try {
      onChange(
        await studioApi.releaseEpisode(t.id, e.id, {
          status,
          publish_at: status === 'scheduled' ? new Date(at).toISOString() : null,
        }),
      )
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  if (!allowed) return <p className="text-text-2 text-sm">{releaseLabel(e)}</p>
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(ev) => {
        ev.preventDefault()
        void submit()
      }}
    >
      <Field label="Release">
        <select
          value={status}
          onChange={(ev) => setStatus(ev.target.value as EpisodeStatus)}
          className={input}
        >
          <option value="draft">Draft (hidden)</option>
          <option value="scheduled" disabled={!ready}>
            Scheduled
          </option>
          <option value="published" disabled={!ready}>
            Out now
          </option>
        </select>
      </Field>
      {status === 'scheduled' && (
        <Field label="Comes out at (your time)">
          <input
            type="datetime-local"
            value={at}
            onChange={(ev) => setAt(ev.target.value)}
            className={input}
          />
        </Field>
      )}
      <button type="submit" disabled={busy} className={btn}>
        Save release
      </button>
      <p className="text-text-2 w-full text-sm">
        {releaseLabel(e)}
        {!ready && ' · Upload the episode’s video before releasing it.'}
      </p>
      {error && (
        <div className="w-full">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
    </form>
  )
}

const MARK_FIELDS = [
  ['intro0', 'Intro starts'],
  ['intro1', 'Intro ends'],
  ['recap0', 'Recap starts'],
  ['recap1', 'Recap ends'],
  ['credits', 'Credits start'],
] as const

/** The episode's own Skip intro / recap and credits, saved with the title's seasons. */
function EpisodeMarkers({
  t,
  e,
  onChange,
}: {
  t: StudioTitle
  e: StudioEpisode
  onChange: (next: StudioTitle) => void
}) {
  const m = e.markers
  const [marks, setMarks] = useState({
    intro0: toClock(m?.intro?.[0]),
    intro1: toClock(m?.intro?.[1]),
    recap0: toClock(m?.recap?.[0]),
    recap1: toClock(m?.recap?.[1]),
    credits: toClock(m?.credits_start),
  })
  const [error, setError] = useState<string | null>(null)
  const pair = (a: string, b: string): [number, number] | null | 'bad' => {
    const x = fromClock(a)
    const y = fromClock(b)
    if (x === null && y === null) return null
    if (x === null || y === null || Number.isNaN(x) || Number.isNaN(y)) return 'bad'
    return [x, y]
  }
  const submit = async () => {
    setError(null)
    const intro = pair(marks.intro0, marks.intro1)
    const recap = pair(marks.recap0, marks.recap1)
    const credits = fromClock(marks.credits)
    if (intro === 'bad' || recap === 'bad' || Number.isNaN(credits))
      return setError('Write markers as m:ss, with both a start and an end.')
    const seasons = t.seasons.map((s) => ({
      ...s,
      episodes: s.episodes.map((x) =>
        x.id === e.id ? { ...x, markers: { intro, recap, credits_start: credits } } : x,
      ),
    }))
    try {
      onChange(await studioApi.update(t.id, { seasons }))
    } catch (err) {
      setError(errorText(err))
    }
  }
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">
        Markers for Skip intro, Skip recap and the credits
      </summary>
      <form
        className="grid gap-2 sm:grid-cols-6"
        onSubmit={(ev) => {
          ev.preventDefault()
          void submit()
        }}
      >
        {MARK_FIELDS.map(([k, label]) => (
          <Field key={k} label={label}>
            <input
              value={marks[k]}
              onChange={(ev) => setMarks({ ...marks, [k]: ev.target.value })}
              placeholder="m:ss"
              className={input}
            />
          </Field>
        ))}
        <button type="submit" className={`${btn} self-end`}>
          Save markers
        </button>
      </form>
      {error && <Notice kind="error">{error}</Notice>}
    </details>
  )
}

/** A series' Video tab (D-079): every episode has its own cut and its own release, drafts
 * hidden from viewers, a scheduled episode out at its time. */
export function EpisodeVideos({
  t,
  editable,
  releasable,
  onChange,
  reload,
}: {
  t: StudioTitle
  editable: boolean
  /** On a title viewers can see, only editors change what is out. */
  releasable: boolean
  onChange: (next: StudioTitle) => void
  reload: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const episodes = t.seasons.flatMap((s) => s.episodes.map((e) => ({ season: s.number, e })))
  if (episodes.length === 0)
    return (
      <Notice kind="error">
        Add the series’ episodes on the Details tab first, then upload each one’s video here.
      </Notice>
    )
  return (
    <section aria-labelledby="episodes-video-h" className="flex flex-col gap-3">
      <h2 id="episodes-video-h" className="font-display text-lg font-semibold">
        Episodes
      </h2>
      <ol className="flex flex-col gap-3">
        {episodes.map(({ season, e }) => {
          const label = `S${season} E${e.number}`
          const video = e.video ?? 'none'
          return (
            <li key={e.id} className="bg-surface flex flex-col gap-3 rounded-3xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  {label} · {e.title || 'Untitled'}
                </p>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${video === 'ready' ? 'bg-accent/20 text-accent-text' : video === 'failed' ? 'text-accent-text bg-white/10' : 'text-text-2 bg-white/10'}`}
                >
                  {VIDEO_LABEL[video]}
                </span>
              </div>
              <Release
                key={`${e.status}-${e.publish_at}-${video}`}
                t={t}
                e={e}
                allowed={releasable}
                onChange={onChange}
              />
              {editable && (
                <EpisodeMarkers key={JSON.stringify(e.markers)} t={t} e={e} onChange={onChange} />
              )}
              {open === e.id ? (
                <UploadPanel
                  title={t}
                  editable={editable}
                  episode={{ id: e.id, label, job_id: e.job_id ?? null }}
                  onJob={reload}
                  onPublished={reload}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setOpen(e.id)}
                  className={`${video === 'none' && editable ? primary : btn} self-start`}
                >
                  {video === 'none' ? (editable ? 'Upload video' : 'Video') : 'Show processing'}
                </button>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

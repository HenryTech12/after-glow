'use client'

import { useEffect, useRef, useState } from 'react'

import { onboardingApi } from '@/lib/api/onboarding'
import type { EpisodeStill, StillFrames, StudioEpisode, StudioTitle } from '@/lib/api/types'

import { btn, errorText, Notice } from './kit'

const TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_BYTES = 10 * 1024 * 1024
const NONE: EpisodeStill = { status: 'none', source: null, src: null, srcset: null, error: '' }

function Frames({
  t,
  e,
  onPick,
}: {
  t: StudioTitle
  e: StudioEpisode
  onPick: (frame: number) => void
}) {
  const [frames, setFrames] = useState<StillFrames | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    onboardingApi.frames(t.id, e.id).then(
      (f) => live && setFrames(f),
      (err: unknown) => live && setError(errorText(err)),
    )
    return () => {
      live = false
    }
  }, [t.id, e.id])
  if (error) return <Notice kind="error">{error}</Notice>
  if (!frames) return <p className="text-text-2 text-sm">Loading frames…</p>
  if (frames.items.length === 0)
    return (
      <p className="text-text-2 text-sm">
        No frames yet: they appear once the episode’s video is processed. Upload a picture instead.
      </p>
    )
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Frames from the video">
      {frames.items.map((f) => (
        <button
          key={f.index}
          type="button"
          onClick={() => onPick(f.index)}
          className="focus-visible:outline-accent-text overflow-hidden rounded-xl border border-transparent hover:border-[var(--gold)] focus-visible:outline-2"
          aria-label={`Use frame ${f.index}`}
        >
          {/* Short-lived signed frame URLs: not for next/image's cache. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={f.url}
            alt=""
            width={160}
            height={90}
            className="aspect-video w-40 object-cover"
          />
        </button>
      ))}
    </div>
  )
}

function Episode({
  t,
  e,
  editable,
  onChanged,
}: {
  t: StudioTitle
  e: StudioEpisode
  editable: boolean
  onChanged: () => void
}) {
  const still = e.still ?? NONE
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  // A new still is made by a worker: look again until it is ready or failed.
  useEffect(() => {
    if (still.status !== 'processing') return
    const id = window.setTimeout(onChanged, 3000)
    return () => window.clearTimeout(id)
  }, [still.status, onChanged])
  const run = (job: () => Promise<EpisodeStill | void>) => {
    setBusy(true)
    setError('')
    job().then(
      () => {
        setBusy(false)
        setPicking(false)
        onChanged()
      },
      (err: unknown) => {
        setBusy(false)
        setError(errorText(err))
      },
    )
  }
  const upload = (f: File | undefined) => {
    if (!f) return
    if (!TYPES.includes(f.type)) return setError('Use a JPEG, PNG or WebP picture.')
    if (f.size > MAX_BYTES) return setError('Use a picture of 10 MB or less.')
    run(() => onboardingApi.uploadStill(t.id, e.id, f))
  }
  const label = e.title || `Episode ${e.number}`
  return (
    <li className="bg-surface-2 grid gap-3 rounded-2xl p-3 sm:grid-cols-[10rem_1fr]">
      <div className="bg-surface aspect-video w-40 overflow-hidden rounded-xl">
        {still.src ? (
          // Served by the media edge (immutable, public), already resized: a plain img.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={still.src}
            srcSet={still.srcset ?? undefined}
            sizes="160px"
            alt={`Still for ${label}`}
            width={160}
            height={90}
            className="size-full object-cover"
          />
        ) : (
          <span className="text-muted flex size-full items-center justify-center text-xs">
            No still
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <p className="font-semibold">
          E{e.number} · {label}
        </p>
        {still.status === 'processing' && (
          <p role="status" className="text-gold-text text-sm">
            Preparing the still…
            {still.src ? ' The current one stays up until it’s ready.' : ''}
          </p>
        )}
        {still.status === 'failed' && (
          <Notice kind="error">{still.error || 'That picture could not be used.'}</Notice>
        )}
        {editable && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => setPicking((p) => !p)}
              aria-expanded={picking}
            >
              Choose a frame
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => file.current?.click()}
            >
              Upload a picture
            </button>
            <input
              ref={file}
              type="file"
              accept={TYPES.join(',')}
              className="sr-only"
              tabIndex={-1}
              aria-label={`Upload a still for ${label}`}
              onChange={(ev) => {
                upload(ev.target.files?.[0])
                ev.target.value = ''
              }}
            />
            {still.src && (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() => run(() => onboardingApi.removeStill(t.id, e.id))}
              >
                Remove
              </button>
            )}
          </div>
        )}
        {picking && (
          <Frames
            t={t}
            e={e}
            onPick={(frame) =>
              run(() => onboardingApi.setStill(t.id, e.id, { source: 'frame', frame }))
            }
          />
        )}
        {busy && <p className="text-text-2 text-sm">Working…</p>}
        {error && <Notice kind="error">{error}</Notice>}
      </div>
    </li>
  )
}

/** Episode stills (D-104): a frame from the cut, or an uploaded 16:9 picture. */
export function EpisodeStills({
  t,
  editable,
  onChanged,
}: {
  t: StudioTitle
  editable: boolean
  onChanged: () => void
}) {
  const episodes = t.seasons.flatMap((s) => s.episodes)
  return (
    <section aria-labelledby="stills-h" className="bg-surface flex flex-col gap-3 rounded-3xl p-4">
      <h2 id="stills-h" className="font-display text-lg font-semibold">
        Episode stills
      </h2>
      <p className="text-text-2 text-sm">
        Shown beside each episode. Pick a frame from its video, or upload a JPEG, PNG or WebP (at
        least 640×360, 1280×720 or more is best; 10 MB at most). Pictures are cropped to 16:9. Save
        new episodes in Details first.
      </p>
      {episodes.length === 0 ? (
        <p className="text-text-2 text-sm">No episodes yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {episodes.map((e) => (
            <Episode key={e.id} t={t} e={e} editable={editable} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  )
}

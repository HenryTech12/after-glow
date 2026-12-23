'use client'

import Link from 'next/link'
import { useId, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { clipsApi } from '@/lib/api/circles'
import type { Clip } from '@/lib/api/types'
import { formatClock } from '@/lib/player/time'
import { BRAND_NAME } from '@/lib/brand'
import { CLIP_LAST_FRACTION, CLIP_MIN_SEC, clipProblem, defaultRange } from '@/lib/clips'
import { useSession } from '@/lib/session'

import { ShareButtons } from './ShareButtons'

export function ClipPanel({
  titleId,
  titleSlug,
  episodeId,
  position,
  duration,
  onClose,
}: {
  titleId: string
  titleSlug: string
  episodeId: string | null
  position: number
  duration: number
  onClose: () => void
}) {
  const { info } = useSession()
  const startId = useId()
  const endId = useId()
  const [initial] = useState(() => defaultRange(position, duration))
  const [start, setStart] = useState(initial[0])
  const [end, setEnd] = useState(initial[1])
  const [caption, setCaption] = useState('')
  const [clip, setClip] = useState<Clip | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const last = Math.floor(duration * CLIP_LAST_FRACTION)
  const problem = clipProblem(start, end, duration)

  const make = async () => {
    setBusy(true)
    setError(null)
    try {
      setClip(
        await clipsApi.create({
          title_id: titleId,
          episode_id: episodeId,
          start_sec: start,
          end_sec: end,
          caption,
        }),
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The clip was not made. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Make a clip" className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-lg font-bold">Clip</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close clip"
          className="ml-auto grid size-11 place-items-center rounded-full hover:bg-white/10"
        >
          ✕
        </button>
      </div>
      {!info.user ? (
        <p className="text-text-2 text-sm">
          <Link
            href={`/login?next=${encodeURIComponent(`/watch/${titleSlug}`)}`}
            className="text-text font-semibold underline"
          >
            Sign in
          </Link>{' '}
          to make and share clips.
        </p>
      ) : clip ? (
        <div className="flex flex-col gap-3">
          <p className="font-semibold">Your clip is ready</p>
          <p className="text-text-2 text-sm">
            {formatClock(clip.start_sec)} – {formatClock(clip.end_sec)} · vertical 9:16 with the{' '}
            {BRAND_NAME} mark and a link back to the title.
          </p>
          <Link href={clip.share_path} className="text-accent-text text-sm font-semibold underline">
            Open the clip page
          </Link>
          <ShareButtons
            path={clip.share_path}
            text={clip.caption || `A moment from ${clip.title.title}`}
          />
          <button
            type="button"
            onClick={() => setClip(null)}
            className="text-text-2 self-start text-sm underline"
          >
            Make another
          </button>
        </div>
      ) : (
        <>
          <p className="text-text-2 text-sm">
            Up to 60 seconds, from anywhere before {formatClock(last)} (endings stay unspoiled).
          </p>
          <div className="flex flex-col gap-1">
            <label htmlFor={startId} className="text-sm font-medium">
              Starts at {formatClock(start)}
            </label>
            <input
              id={startId}
              type="range"
              min={0}
              max={last}
              step={0.5}
              value={start}
              onChange={(e) => {
                const v = Number(e.target.value)
                setStart(v)
                if (end <= v + CLIP_MIN_SEC) setEnd(Math.min(last, v + CLIP_MIN_SEC))
              }}
              className="accent-accent min-h-11"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={endId} className="text-sm font-medium">
              Ends at {formatClock(end)}
            </label>
            <input
              id={endId}
              type="range"
              min={0}
              max={last}
              step={0.5}
              value={end}
              onChange={(e) => setEnd(Number(e.target.value))}
              className="accent-accent min-h-11"
            />
          </div>
          <p className="text-sm tabular-nums">Length {Math.max(0, Math.round(end - start))} s</p>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Caption (optional)
            <input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={120}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
            />
          </label>
          {(problem || error) && (
            <p role="alert" className="text-accent-text text-sm">
              {problem ?? error}
            </p>
          )}
          <button
            type="button"
            onClick={() => void make()}
            disabled={busy || !!problem}
            className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 font-semibold disabled:opacity-50"
          >
            {busy ? 'Making your clip…' : 'Make clip'}
          </button>
        </>
      )}
    </section>
  )
}

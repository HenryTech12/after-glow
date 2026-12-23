'use client'

import { useEffect, useState } from 'react'

import { Dialog } from '@/components/ui/Dialog'
import { api, ApiError } from '@/lib/api/client'
import { downloadsApi } from '@/lib/api/downloads'
import type { DownloadOption, TitleDetail } from '@/lib/api/types'
import { formatBytes } from '@/lib/bytes'
import { enqueue } from '@/lib/downloads/manager'

/** Choose an episode and quality, with size estimates, and queue the download (spec 8.13). */
export default function AddDialog({
  slug,
  onClose,
  userId,
}: {
  slug: string
  onClose: () => void
  userId: string
}) {
  const [title, setTitle] = useState<TitleDetail | null>(null)
  const [options, setOptions] = useState<DownloadOption[] | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [episode, setEpisode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    Promise.all([api.title(slug, ac.signal), downloadsApi.options(slug, ac.signal)])
      .then(([t, o]) => {
        setTitle(t)
        setOptions(o.items)
        // Standard quality by default: a sensible size on mobile data plans.
        setHeight(o.items.find((x) => x.height === 360)?.height ?? o.items[0]?.height ?? null)
        setEpisode(t.kind === 'series' ? (t.seasons[0]?.episodes[0]?.id ?? null) : null)
      })
      .catch((err: unknown) => {
        if (!ac.signal.aborted)
          setError(err instanceof ApiError ? err.message : 'Could not load the download options.')
      })
    return () => ac.abort()
  }, [slug])
  const start = async () => {
    if (!title || height === null) return
    setBusy(true)
    setError(null)
    try {
      enqueue(
        await downloadsApi.create({ title_id: title.id, episode_id: episode, height }),
        userId,
      )
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The download did not start. Try again.')
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title={title ? `Download ${title.title}` : 'Download'}>
      <div className="flex flex-col gap-4">
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
        {!options && !error && (
          <div aria-busy="true" className="bg-surface-2 h-40 animate-pulse rounded-2xl" />
        )}
        {title?.kind === 'series' && (
          <label className="flex flex-col gap-1 text-sm font-medium">
            Episode
            <select
              value={episode ?? ''}
              onChange={(e) => setEpisode(e.target.value)}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
            >
              {title.seasons.flatMap((s) =>
                s.episodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    S{s.number} E{ep.number} · {ep.title}
                  </option>
                )),
              )}
            </select>
          </label>
        )}
        {options && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Quality</legend>
            {options.map((o) => (
              <label
                key={o.height}
                className="bg-surface-2 flex min-h-11 items-center gap-3 rounded-xl px-3 py-2"
              >
                <input
                  type="radio"
                  name="quality"
                  checked={height === o.height}
                  onChange={() => setHeight(o.height)}
                  className="accent-accent size-5"
                />
                <span className="flex-1">{o.label}</span>
                <span className="text-text-2 text-sm tabular-nums">
                  about {formatBytes(o.size_bytes)}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          disabled={busy || !options || height === null}
          onClick={() => void start()}
          className="bg-accent hover:bg-accent-hover min-h-12 rounded-full font-semibold disabled:opacity-50"
        >
          Download
        </button>
      </div>
    </Dialog>
  )
}

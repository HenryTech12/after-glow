'use client'

import { useEffect, useId, useRef, useState } from 'react'

import {
  ALLOWED_VIDEO_TYPES,
  cancelUpload,
  MAX_VIDEO_BYTES,
  probeVideo,
  startUpload,
  studioApi,
} from '@/lib/api/studio'
import type { ProcessingJob, RightsBasis, StudioTitle, UploadSession } from '@/lib/api/types'
import { meteredConnection, uploadFile } from '@/lib/api/upload'
import { formatBytes } from '@/lib/bytes'

import { JobProgress } from './JobProgress'
import { btn, errorText, Notice, primary } from './kit'

type Phase =
  | { kind: 'idle' }
  | { kind: 'metered'; file: File }
  | { kind: 'starting' }
  | { kind: 'uploading'; sent: number; total: number }
  | { kind: 'paused'; sent: number; total: number; offline: boolean }

/** Live job state, polled while processing runs: often while it is checked, queued and
 * encoding H.264, gently during AV1 (the title already plays; it can take hours). */
export function useJob(jobId: string | null) {
  const [job, setJob] = useState<ProcessingJob | null>(null)
  useEffect(() => {
    if (!jobId) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const tick = () =>
      studioApi
        .jobs()
        .then(({ items }) => {
          if (!live) return
          const j = items.find((x) => x.id === jobId) ?? null
          setJob(j)
          if (j && j.stage !== 'ready' && j.stage !== 'failed')
            timer = setTimeout(tick, j.stage === 'av1' ? 5000 : 2000)
        })
        .catch(() => {
          if (live) timer = setTimeout(tick, 4000)
        })
    void tick()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [jobId])
  return [job, setJob] as const
}

/** The upload wizard (spec 8.16, D-070): rights declaration, validation, then straight to
 * storage in checksummed parts, several at once, resumable after a pause, a lost connection
 * or a reload (choose the same file again). */
export function UploadPanel({
  title,
  editable,
  onJob,
  onPublished,
  episode,
}: {
  title: StudioTitle
  editable: boolean
  onJob: (jobId: string) => void
  /** Once the job's H.264 ladder is out (playable), so the caller can refresh its state. */
  onPublished?: () => void
  /** For a series: the episode this video is the cut of (D-079), with its "S1 E2" label. */
  episode?: { id: string; label: string; job_id: string | null }
}) {
  const jobId = episode ? episode.job_id : title.job_id
  const [job, setJob] = useJob(jobId)
  const rightsName = useId()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [replace, setReplace] = useState(false)
  const [basis, setBasis] = useState<RightsBasis | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const file = useRef<File | null>(null)
  const session = useRef<UploadSession | null>(null)
  const pausedByUser = useRef(false)
  const published = job?.published === true
  const wasPublished = useRef(published)
  useEffect(() => {
    if (published && !wasPublished.current) onPublished?.()
    wasPublished.current = published
  }, [published, onPublished])

  const upload = async (f: File) => {
    setError(null)
    file.current = f
    pausedByUser.current = false
    const ac = new AbortController()
    abort.current = ac
    setPhase({ kind: 'starting' })
    try {
      const meta = await probeVideo(f)
      // Choosing the same file again returns the same session, with what storage holds.
      const s = await startUpload({
        title_id: title.id,
        ...(episode ? { episode_id: episode.id } : {}),
        filename: f.name,
        size: f.size,
        type: f.type,
        ...meta,
        rights_basis: basis!,
        rights_confirmed: confirmed,
      })
      session.current = s
      setPhase({ kind: 'uploading', sent: 0, total: f.size })
      const j = await uploadFile(f, s, {
        signal: ac.signal,
        onProgress: (sent) => setPhase({ kind: 'uploading', sent, total: f.size }),
      })
      session.current = null
      setPhase({ kind: 'idle' })
      setReplace(false)
      setJob(j)
      onJob(j.id)
    } catch (err) {
      if (ac.signal.aborted) {
        setPhase((p) =>
          p.kind === 'uploading'
            ? { kind: 'paused', sent: p.sent, total: p.total, offline: !pausedByUser.current }
            : p.kind === 'paused'
              ? p
              : { kind: 'idle' },
        )
      } else {
        setPhase({ kind: 'idle' })
        setError(`${errorText(err)} Choose the same file again to carry on where it stopped.`)
      }
    }
  }

  // The connection dropped: pause (parts already stored stay), and carry on when it is back.
  useEffect(() => {
    const offline = () => {
      if (abort.current && !abort.current.signal.aborted && phase.kind === 'uploading') {
        abort.current.abort()
      }
    }
    const online = () => {
      if (phase.kind === 'paused' && phase.offline && file.current) void upload(file.current)
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    return () => {
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  })

  // Leaving mid-upload: the browser asks first (what is stored stays for 7 days).
  useEffect(() => {
    if (phase.kind !== 'uploading') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [phase.kind])

  const choose = (f: File) => {
    setError(null)
    if (!ALLOWED_VIDEO_TYPES.includes(f.type))
      return setError('Upload an MP4, MOV, MKV or WebM video.')
    if (f.size > MAX_VIDEO_BYTES) return setError('Videos can be up to 50 GB.')
    if (f.size === 0) return setError('That file is empty.')
    if (meteredConnection()) return setPhase({ kind: 'metered', file: f })
    void upload(f)
  }

  const pause = () => {
    pausedByUser.current = true
    abort.current?.abort()
  }

  const cancel = async () => {
    const s = session.current
    pausedByUser.current = true
    abort.current?.abort()
    session.current = null
    file.current = null
    setPhase({ kind: 'idle' })
    if (s) await cancelUpload(s.id).catch((err) => setError(errorText(err)))
  }

  const retry = async () => {
    if (!job) return
    try {
      setJob(await studioApi.retry(job.id))
    } catch (err) {
      setError(errorText(err))
    }
  }

  const declared = basis !== null && confirmed
  const showPicker = editable && (replace || !jobId) && phase.kind === 'idle'
  const headingId = `${rightsName}-h`
  return (
    <section aria-labelledby={headingId} className="bg-surface flex flex-col gap-4 rounded-3xl p-4">
      <h2 id={headingId} className="font-display text-lg font-semibold">
        {episode ? `Video for ${episode.label}` : 'Video'}
      </h2>
      {!episode && !title.job_id && title.created_by === 'seed' && (
        <p className="text-text-2 text-sm">
          This title plays the sample stream (placeholder media). Upload the real film to replace
          it.
        </p>
      )}
      {job && !replace && (
        <>
          <JobProgress job={job} />
          <div className="flex flex-wrap gap-2">
            {job.stage === 'failed' && editable && (
              <button type="button" onClick={() => void retry()} className={primary}>
                Retry processing
              </button>
            )}
            {editable && ['ready', 'failed', 'waiting', 'av1'].includes(job.stage) && (
              <button type="button" onClick={() => setReplace(true)} className={btn}>
                Replace video
              </button>
            )}
          </div>
        </>
      )}
      {showPicker && (
        <>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">Your rights to this film</legend>
            {(
              [
                ['owner', 'I own this film (I made it, or my company did)'],
                ['licensed', 'I hold a licence to distribute it, recorded on the Rights tab'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="radio"
                  name={rightsName}
                  value={value}
                  checked={basis === value}
                  onChange={() => setBasis(value)}
                  className="accent-accent size-5"
                />
                {label}
              </label>
            ))}
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="accent-accent size-5"
              />
              I confirm this, and that the upload is stored with the title’s licence record.
            </label>
          </fieldset>
          <label
            aria-disabled={!declared}
            className={`border-border flex flex-col items-center gap-2 rounded-2xl border border-dashed p-6 text-center ${declared ? 'cursor-pointer hover:bg-white/5' : 'cursor-not-allowed opacity-60'}`}
          >
            <span className="font-semibold">Choose a video file</span>
            <span className="text-text-2 text-sm">
              {declared
                ? 'MP4, MOV, MKV or WebM, up to 50 GB. It uploads straight to storage in 8 MB parts.'
                : 'Confirm your rights to the film first.'}
            </span>
            <input
              type="file"
              accept={ALLOWED_VIDEO_TYPES.join(',')}
              aria-label="Video file"
              disabled={!declared}
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) choose(f)
              }}
            />
          </label>
        </>
      )}
      {phase.kind === 'metered' && (
        <div role="alertdialog" aria-label="Mobile data" className="flex flex-col gap-3">
          <p className="text-gold-text text-sm">
            You seem to be on mobile data or Data Saver. This file is {formatBytes(phase.file.size)}
            ; uploading it may use that much of your data.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={() => void upload(phase.file)}>
              Upload anyway
            </button>
            <button type="button" className={btn} onClick={() => setPhase({ kind: 'idle' })}>
              Wait for Wi-Fi
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'starting' && <p role="status">Checking the file…</p>}
      {(phase.kind === 'uploading' || phase.kind === 'paused') && (
        <div className="flex flex-col gap-2">
          <div className="flex justify-between text-sm" role="status">
            <span>
              {phase.kind === 'uploading'
                ? 'Uploading'
                : phase.offline
                  ? 'Paused: no connection. It carries on when you are back online.'
                  : 'Paused'}
            </span>
            <span className="tabular-nums">
              {formatBytes(phase.sent)} of {formatBytes(phase.total)}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Upload"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((phase.sent / phase.total) * 100)}
            className="h-2 overflow-hidden rounded-full bg-white/10"
          >
            <div
              className="bg-accent h-full"
              style={{ width: `${(phase.sent / phase.total) * 100}%` }}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {phase.kind === 'uploading' ? (
              <button type="button" onClick={pause} className={btn}>
                Pause
              </button>
            ) : (
              <button
                type="button"
                onClick={() => file.current && void upload(file.current)}
                className={btn}
              >
                Resume
              </button>
            )}
            <button type="button" onClick={() => void cancel()} className={btn}>
              Cancel upload
            </button>
          </div>
        </div>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </section>
  )
}

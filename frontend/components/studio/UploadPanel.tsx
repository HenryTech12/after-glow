'use client'

import { useEffect, useRef, useState } from 'react'

import {
  ALLOWED_VIDEO_TYPES,
  MAX_VIDEO_BYTES,
  probeVideo,
  sha256File,
  startUpload,
  studioApi,
  uploadParts,
} from '@/lib/api/studio'
import type { ProcessingJob, StudioTitle } from '@/lib/api/types'
import { formatBytes } from '@/lib/bytes'

import { JobProgress } from './JobProgress'
import { btn, errorText, Notice, primary } from './kit'

type Phase =
  | { kind: 'idle' }
  | { kind: 'checking'; fraction: number }
  | { kind: 'uploading'; sent: number; total: number }
  | { kind: 'paused'; sent: number; total: number }

/** Live job state, polled while processing runs. */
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
          if (j && j.stage !== 'ready' && j.stage !== 'failed') timer = setTimeout(tick, 1500)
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

/** The upload wizard (spec 8.16): validate, checksum, presigned multipart, resumable. */
export function UploadPanel({
  title,
  editable,
  onJob,
}: {
  title: StudioTitle
  editable: boolean
  onJob: (jobId: string) => void
}) {
  const [job, setJob] = useJob(title.job_id)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [replace, setReplace] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const file = useRef<File | null>(null)

  const run = async (f: File) => {
    setError(null)
    if (!ALLOWED_VIDEO_TYPES.includes(f.type))
      return setError('Upload an MP4, MOV, MKV or WebM video.')
    if (f.size > MAX_VIDEO_BYTES) return setError('Videos can be up to 50 GB.')
    if (f.size === 0) return setError('That file is empty.')
    file.current = f
    const ac = new AbortController()
    abort.current = ac
    try {
      const meta = await probeVideo(f)
      setPhase({ kind: 'checking', fraction: 0 })
      const sha = await sha256File(f, (fraction) => setPhase({ kind: 'checking', fraction }))
      const session = await startUpload({
        title_id: title.id,
        filename: f.name,
        size: f.size,
        type: f.type,
        ...meta,
      })
      setPhase({ kind: 'uploading', sent: 0, total: f.size })
      const j = await uploadParts(f, session, sha, {
        signal: ac.signal,
        onProgress: (sent) => setPhase({ kind: 'uploading', sent, total: f.size }),
      })
      setPhase({ kind: 'idle' })
      setReplace(false)
      setJob(j)
      onJob(j.id)
    } catch (err) {
      if (ac.signal.aborted) {
        setPhase((p) =>
          p.kind === 'uploading'
            ? { kind: 'paused', sent: p.sent, total: p.total }
            : { kind: 'idle' },
        )
      } else {
        setPhase({ kind: 'idle' })
        setError(`${errorText(err)} Choose the same file again to resume where it stopped.`)
      }
    }
  }

  const retry = async () => {
    if (!job) return
    try {
      setJob(await studioApi.retry(job.id))
    } catch (err) {
      setError(errorText(err))
    }
  }

  const showPicker = editable && (replace || !title.job_id) && phase.kind === 'idle'
  return (
    <section aria-labelledby="video-h" className="bg-surface flex flex-col gap-4 rounded-3xl p-4">
      <h2 id="video-h" className="font-display text-lg font-semibold">
        Video
      </h2>
      {!title.job_id && title.created_by === 'seed' && (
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
            {editable && (job.stage === 'ready' || job.stage === 'failed') && (
              <button type="button" onClick={() => setReplace(true)} className={btn}>
                Replace video
              </button>
            )}
          </div>
        </>
      )}
      {showPicker && (
        <label className="border-border flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed p-6 text-center hover:bg-white/5">
          <span className="font-semibold">Choose a video file</span>
          <span className="text-text-2 text-sm">
            MP4, MOV, MKV or WebM, up to 50 GB. It uploads straight to storage in 8 MB parts.
          </span>
          <input
            type="file"
            accept={ALLOWED_VIDEO_TYPES.join(',')}
            aria-label="Video file"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void run(f)
            }}
          />
        </label>
      )}
      {phase.kind === 'checking' && (
        <p role="status">Checking the file… {Math.round(phase.fraction * 100)}%</p>
      )}
      {(phase.kind === 'uploading' || phase.kind === 'paused') && (
        <div className="flex flex-col gap-2">
          <div className="flex justify-between text-sm">
            <span>{phase.kind === 'paused' ? 'Paused' : 'Uploading'}</span>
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
          {phase.kind === 'uploading' ? (
            <button
              type="button"
              onClick={() => abort.current?.abort()}
              className={`${btn} self-start`}
            >
              Pause
            </button>
          ) : (
            <button
              type="button"
              onClick={() => file.current && void run(file.current)}
              className={`${btn} self-start`}
            >
              Resume
            </button>
          )}
        </div>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </section>
  )
}

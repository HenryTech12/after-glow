'use client'

import type { JobStage, ProcessingJob } from '@/lib/api/types'

const STEPS: { stage: JobStage; label: string }[] = [
  { stage: 'uploading', label: 'Upload' },
  { stage: 'probe', label: 'Check' },
  { stage: 'waiting', label: 'Waiting to encode' },
  { stage: 'h264', label: 'H.264 ladder' },
  { stage: 'subtitles', label: 'Auto subtitles' },
  { stage: 'av1', label: 'AV1 ladder' },
  { stage: 'ready', label: 'Ready' },
]
const ORDER = STEPS.map((s) => s.stage)

export const stageLabel = (j: ProcessingJob) =>
  j.stage === 'failed' ? 'Failed' : (STEPS.find((s) => s.stage === j.stage)?.label ?? j.stage)

/** The pipeline as steps (spec 8.16): done, current with progress, waiting; or failed. */
export function JobProgress({ job }: { job: ProcessingJob }) {
  const at = job.stage === 'failed' ? -1 : ORDER.indexOf(job.stage)
  const h264 = job.ladder.filter((r) => r.codec === 'h264')
  return (
    <div className="flex flex-col gap-3">
      <ol aria-label="Processing steps" className="grid grid-cols-3 gap-2 sm:grid-cols-7">
        {STEPS.map((s, i) => {
          const done = at > i || job.stage === 'ready'
          const current = at === i && job.stage !== 'ready'
          return (
            <li
              key={s.stage}
              aria-current={current ? 'step' : undefined}
              className={`rounded-xl px-2 py-2 text-xs ${done ? 'bg-accent/20' : current ? 'bg-gold/15' : 'text-text-2 bg-white/5'}`}
            >
              <span className="block font-semibold">{s.label}</span>
              <span>
                {done
                  ? 'Done'
                  : current
                    ? `${Math.round(job.progress * 100)}%`
                    : job.stage === 'failed'
                      ? '—'
                      : 'Waiting'}
              </span>
            </li>
          )
        })}
      </ol>
      {job.stage === 'waiting' && (
        <p role="status" className="text-text-2 text-sm">
          Uploaded and checked. Waiting to encode: the ladder below is made next.
        </p>
      )}
      {job.stage === 'failed' && job.error && (
        <p role="alert" className="text-accent-text text-sm">
          {job.error}
        </p>
      )}
      <p className="text-text-2 text-xs">
        {job.file.name} · {job.file.width}×{job.file.height} · ladder{' '}
        {h264.map((r) => `${r.height}p`).join(', ')} (H.264 capped CRF, then AV1)
      </p>
    </div>
  )
}

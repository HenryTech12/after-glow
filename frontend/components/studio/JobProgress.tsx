'use client'

import type { JobStage, JobSubtitles, ProcessingJob, RenditionProgress } from '@/lib/api/types'

// The stages the pipeline runs (D-071). Auto subtitles run beside it, not as a stage (D-073).
const STEPS: { stage: JobStage; label: string }[] = [
  { stage: 'uploading', label: 'Upload' },
  { stage: 'probe', label: 'Check' },
  { stage: 'waiting', label: 'Queued' },
  { stage: 'h264', label: 'H.264 ladder' },
  { stage: 'av1', label: 'AV1 ladder' },
  { stage: 'ready', label: 'Ready' },
]
const ORDER = STEPS.map((s) => s.stage)

export const stageLabel = (j: ProcessingJob) =>
  j.stage === 'failed' ? 'Failed' : (STEPS.find((s) => s.stage === j.stage)?.label ?? j.stage)

/** How far a stage is, from its renditions; the job's own figure before they exist. */
function stageProgress(job: ProcessingJob, stage: JobStage): number {
  const rows = job.renditions.filter((r) => r.stage === stage)
  if (rows.length === 0) return job.progress
  const done = rows.reduce((sum, r) => sum + (r.status === 'done' ? 1 : r.progress), 0)
  return done / rows.length
}

function renditionName(r: RenditionProgress): string {
  if (r.kind === 'posters') return 'Poster frames'
  if (r.kind === 'audio') return `Audio · ${r.label ?? r.language ?? 'track'}`
  return `${r.codec === 'h264' ? 'H.264' : 'AV1'} ${r.height ?? ''}p`
}

function megabytes(bytes: number): string {
  const mb = bytes / 1e6
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

function detail(r: RenditionProgress): string {
  if (r.status === 'failed') return 'Failed'
  if (r.status === 'pending') return 'Waiting'
  if (r.status === 'running') return `${Math.round(r.progress * 100)}%`
  const parts = []
  if (r.width && r.height) parts.push(`${r.width}×${r.height}`)
  if (r.bytes != null) parts.push(megabytes(r.bytes))
  if (r.avg_kbps != null) parts.push(`${r.avg_kbps} kbps`)
  return parts.join(' · ') || 'Done'
}

function Renditions({ rows }: { rows: RenditionProgress[] }) {
  return (
    <ul aria-label="Renditions" className="grid gap-1.5 sm:grid-cols-2">
      {rows.map((r) => (
        <li key={r.name} className="rounded-lg bg-white/5 px-3 py-2 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-semibold">{renditionName(r)}</span>
            <span className={r.status === 'failed' ? 'text-accent-text' : 'text-text-2'}>
              {detail(r)}
            </span>
          </div>
          {(r.status === 'running' || r.status === 'done') && (
            <div
              role="progressbar"
              aria-label={`${renditionName(r)} progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((r.status === 'done' ? 1 : r.progress) * 100)}
              className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10"
            >
              <div
                className="bg-accent h-full origin-left rounded-full"
                style={{ transform: `scaleX(${r.status === 'done' ? 1 : r.progress})` }}
              />
            </div>
          )}
          {r.status === 'failed' && r.error && <p className="text-accent-text mt-1">{r.error}</p>}
        </li>
      ))}
    </ul>
  )
}

const SUBTITLE_STATE: Record<JobSubtitles['status'], string> = {
  queued: 'Waiting',
  running: '',
  draft: 'Draft ready to review',
  ready: 'Reviewed',
  failed: 'Failed',
  skipped: 'Not transcribed',
}

/** Auto subtitles, made from each audio track beside the encoder (D-073). */
function Subtitles({ tracks }: { tracks: JobSubtitles[] }) {
  return (
    <div>
      <p className="text-text-2 text-xs font-semibold">
        Auto subtitles (never shown to viewers until reviewed in the Subtitles tab)
      </p>
      <ul aria-label="Auto subtitles" className="mt-1 flex flex-wrap gap-1.5">
        {tracks.map((t) => (
          <li key={t.id} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs">
            <span className="font-semibold">{t.label}</span> ·{' '}
            <span className={t.status === 'failed' ? 'text-accent-text' : 'text-text-2'}>
              {t.status === 'running'
                ? `Transcribing ${Math.round(t.progress * 100)}%`
                : SUBTITLE_STATE[t.status]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The pipeline as steps (spec 8.16), then each rendition with its own progress (D-071). */
export function JobProgress({ job }: { job: ProcessingJob }) {
  const at = job.stage === 'failed' ? -1 : ORDER.indexOf(job.stage)
  const h264 = job.ladder.filter((r) => r.codec === 'h264')
  const published = job.published && job.stage !== 'failed'
  return (
    <div className="flex flex-col gap-3">
      <ol aria-label="Processing steps" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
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
                    ? `${Math.round(stageProgress(job, s.stage) * 100)}%`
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
          Uploaded and checked. Queued for the encoder: the ladder below is made next.
        </p>
      )}
      {published && (
        <p role="status" className="text-text-2 text-sm">
          The H.264 ladder is live: the title can be published.
          {job.stage === 'h264' ? ' 1080p is still encoding and joins when it is done.' : ''}
          {job.stage === 'av1' ? ' AV1 is being added for phones that can play it.' : ''}
        </p>
      )}
      {job.stage === 'failed' && job.error && (
        <p role="alert" className="text-accent-text text-sm">
          {job.error}
        </p>
      )}
      {job.renditions.length > 0 && <Renditions rows={job.renditions} />}
      {job.subtitles.length > 0 && <Subtitles tracks={job.subtitles} />}
      <p className="text-text-2 text-xs">
        {job.file.name} · {job.file.width}×{job.file.height} · ladder{' '}
        {h264.map((r) => `${r.height}p`).join(', ')} (H.264 capped CRF, then AV1)
      </p>
    </div>
  )
}

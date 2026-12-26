'use client'

import { useEffect, useRef, useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type {
  StudioSubtitleDetail,
  StudioSubtitleTrack,
  StudioSubtitles,
  StudioTitle,
  SubtitleCue,
} from '@/lib/api/types'

import { btn, errorText, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

type Message = { kind: 'ok' | 'error'; text: string } | null

/** What a track's state means for viewers, in words (D-073). */
export function trackBadge(t: StudioSubtitleTrack): string {
  switch (t.status) {
    case 'queued':
      return 'Waiting to transcribe'
    case 'running':
      return `Transcribing ${Math.round(t.progress * 100)}%`
    case 'draft':
      return t.origin === 'auto' ? 'Auto draft: not shown to viewers' : 'Draft'
    case 'ready':
      return t.origin === 'upload' ? 'Uploaded: live' : 'Reviewed: live'
    case 'failed':
      return 'Failed'
    case 'skipped':
      return 'Not transcribed'
  }
}

const busy = (t: StudioSubtitleTrack) => t.status === 'queued' || t.status === 'running'

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function CueEditor({
  title,
  track,
  editable,
  onChange,
  onClose,
}: {
  title: StudioTitle
  track: StudioSubtitleDetail
  editable: boolean
  onChange: (t: StudioSubtitleDetail) => void
  onClose: () => void
}) {
  const [cues, setCues] = useState<SubtitleCue[]>(track.cues)
  const [dirty, setDirty] = useState(false)
  const [working, setWorking] = useState(false)
  const [msg, setMsg] = useState<Message>(null)
  const set = (i: number, c: Partial<SubtitleCue>) => {
    setDirty(true)
    setCues((cs) => cs.map((x, j) => (j === i ? { ...x, ...c } : x)))
  }
  const act = async (fn: () => Promise<StudioSubtitleDetail>, ok: string) => {
    setMsg(null)
    setWorking(true)
    try {
      const next = await fn()
      setCues(next.cues)
      setDirty(false)
      onChange(next)
      setMsg({ kind: 'ok', text: ok })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    } finally {
      setWorking(false)
    }
  }
  const save = () =>
    act(
      () => studioApi.saveSubtitles(title.id, track.id, cues, track.version),
      track.status === 'ready'
        ? 'Saved. Viewers see this version now.'
        : 'Draft saved. Viewers do not see it until it is approved.',
    )
  // Saves first when there are edits, then approves the version just saved.
  const approve = () =>
    act(async () => {
      const saved = dirty
        ? await studioApi.saveSubtitles(title.id, track.id, cues, track.version)
        : track
      return studioApi.approveSubtitles(title.id, track.id, saved.version)
    }, 'Approved. Viewers can now choose these subtitles.')
  const canChange = editable && !busy(track)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          {track.label} · <span className="text-text-2 font-normal">{trackBadge(track)}</span>
        </h3>
        <button type="button" onClick={onClose} className={btn}>
          Back to tracks
        </button>
      </div>
      {track.origin === 'auto' && track.status === 'draft' && (
        <p className="text-text-2 text-sm">
          Made by speech-to-text{track.engine ? ` (${track.engine})` : ''}. Check names, places and
          timings, then approve it to make it live.
        </p>
      )}
      <ol aria-label="Cues" className="flex flex-col gap-2">
        {cues.map((c, i) => (
          <li
            key={i}
            className="bg-surface-2 grid grid-cols-[auto_auto_1fr_auto] items-start gap-2 rounded-xl p-2"
          >
            <label className="text-xs">
              Start (s)
              <input
                type="number"
                step="0.1"
                min="0"
                value={c.start}
                disabled={!canChange}
                onChange={(e) => set(i, { start: Number(e.target.value) })}
                className={`${input} w-24`}
              />
            </label>
            <label className="text-xs">
              End (s)
              <input
                type="number"
                step="0.1"
                min="0"
                value={c.end}
                disabled={!canChange}
                onChange={(e) => set(i, { end: Number(e.target.value) })}
                className={`${input} w-24`}
              />
            </label>
            <label className="text-xs">
              Text
              <textarea
                rows={2}
                value={c.text}
                disabled={!canChange}
                onChange={(e) => set(i, { text: e.target.value })}
                className={`${input} py-2`}
              />
            </label>
            {canChange && (
              <button
                type="button"
                aria-label={`Delete cue ${i + 1}`}
                onClick={() => {
                  setDirty(true)
                  setCues((cs) => cs.filter((_, j) => j !== i))
                }}
                className="mt-4 min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
              >
                Delete
              </button>
            )}
          </li>
        ))}
      </ol>
      {cues.length === 0 && <p className="text-text-2 text-sm">No cues yet.</p>}
      {canChange && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              const last = cues.at(-1)
              const start = last ? last.end + 0.5 : 0
              setDirty(true)
              setCues((cs) => [...cs, { start, end: start + 3, text: '' }])
            }}
            className={btn}
          >
            Add cue
          </button>
          <button
            type="button"
            disabled={
              working || (!dirty && track.status !== 'failed' && track.status !== 'skipped')
            }
            onClick={() => void save()}
            className={track.status === 'draft' ? btn : primary}
          >
            {track.status === 'ready' ? 'Save live subtitles' : 'Save draft'}
          </button>
          {track.status === 'draft' && (
            <button
              type="button"
              disabled={working || cues.length === 0}
              onClick={() => void approve()}
              className={primary}
            >
              Approve for viewers
            </button>
          )}
        </div>
      )}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </div>
  )
}

function UploadForm({
  title,
  onDone,
  initialLanguage = '',
}: {
  title: StudioTitle
  onDone: (msg: string) => void
  /** Set when a skipped track's "Upload subtitles for this language" opened the form. */
  initialLanguage?: string
}) {
  const [language, setLanguage] = useState(initialLanguage)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (initialLanguage) fileRef.current?.focus()
  }, [initialLanguage])
  const [label, setLabel] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (!file) return
    setError(null)
    const format = file.name.toLowerCase().endsWith('.vtt') ? 'vtt' : 'srt'
    if (!/\.(srt|vtt)$/i.test(file.name)) {
      setError('Choose an .srt or .vtt file.')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Subtitle files can be at most 2 MB.')
      return
    }
    setWorking(true)
    try {
      const data = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
      const t = await studioApi.uploadSubtitles(title.id, {
        language: language.trim(),
        label: label.trim() || undefined,
        format,
        data,
      })
      setFile(null)
      setLanguage('')
      setLabel('')
      onDone(`${t.label} subtitles uploaded (${t.cue_count} cues). They are live for viewers.`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setWorking(false)
    }
  }
  return (
    <form
      aria-label="Upload subtitles"
      className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h3 className="font-semibold">Upload your own (.srt or .vtt)</h3>
      <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
        <label className="text-xs">
          Language code
          <input
            required
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            placeholder="en, yo, pcm"
            pattern="[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}"
            className={input}
          />
        </label>
        <label className="text-xs">
          Name viewers see (optional)
          <input
            value={label}
            maxLength={64}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="English (SDH)"
            className={input}
          />
        </label>
      </div>
      <label className="text-xs">
        File
        <input
          ref={fileRef}
          type="file"
          required
          accept=".srt,.vtt,text/vtt,application/x-subrip"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block min-h-11 text-sm"
        />
      </label>
      <p className="text-text-2 text-xs">
        Uploaded subtitles go live at once, replacing an earlier upload in the same language.
      </p>
      <div>
        <button type="submit" disabled={working || !file} className={primary}>
          {working ? 'Uploading…' : 'Upload subtitles'}
        </button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
    </form>
  )
}

function TrackList({
  title,
  data,
  editable,
  onOpen,
  onChanged,
  onUpload,
}: {
  title: StudioTitle
  data: StudioSubtitles
  editable: boolean
  onOpen: (id: string) => void
  onChanged: (msg: Message) => void
  onUpload: (language: string) => void
}) {
  const base = (tag: string) => tag.toLowerCase().split('-')[0]
  const uploaded = new Set(
    data.items.filter((t) => t.origin === 'upload').map((t) => base(t.language)),
  )
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn()
      onChanged({ kind: 'ok', text: ok })
    } catch (err) {
      onChanged({ kind: 'error', text: errorText(err) })
    }
  }
  if (!data.asset_id)
    return (
      <p className="text-text-2 text-sm">
        Upload the film first: auto subtitles are made from its audio while it encodes, and uploaded
        subtitles are timed to it.
      </p>
    )
  return (
    <ul aria-label="Subtitle tracks" className="flex flex-col gap-2">
      {data.items.length === 0 && <li className="text-text-2 text-sm">No subtitle tracks yet.</li>}
      {data.items.map((t) => (
        <li
          key={t.id}
          className="bg-surface-2 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2"
        >
          <div className="min-w-0">
            <p className="font-semibold">
              {t.label} <span className="text-text-2 text-xs font-normal">({t.language})</span>
            </p>
            <p className={`text-xs ${t.status === 'failed' ? 'text-accent-text' : 'text-text-2'}`}>
              {trackBadge(t)}
              {t.cue_count ? ` · ${t.cue_count} cues` : ''}
              {t.reviewed_by && t.status === 'ready' ? ` · by ${t.reviewed_by}` : ''}
            </p>
            {t.status === 'skipped' && uploaded.has(base(t.language)) ? (
              <p className="text-text-2 text-xs">Your uploaded subtitles cover this language.</p>
            ) : (
              t.error && <p className="text-text-2 text-xs">{t.error}</p>
            )}
            {busy(t) && (
              <div
                role="progressbar"
                aria-label={`${t.label} transcription`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(t.progress * 100)}
                className="mt-1 h-1 w-40 overflow-hidden rounded-full bg-white/10"
              >
                <div
                  className="bg-gold h-full origin-left rounded-full"
                  style={{ transform: `scaleX(${t.progress})` }}
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {editable && t.status === 'skipped' && !uploaded.has(base(t.language)) && (
              <button type="button" onClick={() => onUpload(t.language)} className={primary}>
                Upload subtitles for this language
                <span className="sr-only"> ({t.label})</span>
              </button>
            )}
            {!busy(t) && (
              <button type="button" onClick={() => onOpen(t.id)} className={btn}>
                {editable
                  ? t.status === 'draft'
                    ? 'Review'
                    : t.status === 'failed' || t.status === 'skipped'
                      ? 'Write by hand'
                      : 'Edit'
                  : 'View'}
                <span className="sr-only"> {t.label}</span>
              </button>
            )}
            {editable && t.origin === 'auto' && t.status === 'failed' && (
              <button
                type="button"
                onClick={() =>
                  void act(
                    () => studioApi.retrySubtitles(title.id, t.id),
                    `${t.label}: transcribing again.`,
                  )
                }
                className={btn}
              >
                Retry
              </button>
            )}
            {editable && t.origin === 'auto' && t.status === 'ready' && (
              <button
                type="button"
                onClick={() =>
                  void act(
                    () => studioApi.withdrawSubtitles(title.id, t.id),
                    `${t.label} withdrawn: viewers no longer see it.`,
                  )
                }
                className={btn}
              >
                Withdraw
              </button>
            )}
            {editable && t.origin === 'upload' && (
              <button
                type="button"
                onClick={() =>
                  void act(() => studioApi.deleteSubtitles(title.id, t.id), `${t.label} deleted.`)
                }
                className={btn}
              >
                Delete<span className="sr-only"> {t.label}</span>
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

/** Subtitles (spec 7.4, 8.16; D-073): auto drafts from the film's audio, reviewed here before
 * viewers see them, and the creator's own .srt or .vtt uploads. */
export function SubtitleEditor({ title, editable }: { title: StudioTitle; editable: boolean }) {
  const data = useLoad(() => studioApi.subtitles(title.id), title.id)
  const [open, setOpen] = useState<StudioSubtitleDetail | null>(null)
  const [msg, setMsg] = useState<Message>(null)
  // The language a skipped track asked to upload; the count remounts the form each time.
  const [uploadFor, setUploadFor] = useState({ language: '', n: 0 })
  const working = data.data?.items.some(busy) ?? false
  // While a track is being transcribed, check on it every few seconds.
  useEffect(() => {
    if (!working || open) return
    const id = setInterval(data.reload, 4000)
    return () => clearInterval(id)
  }, [working, open, data.reload])
  const openTrack = async (id: string) => {
    setMsg(null)
    try {
      setOpen(await studioApi.subtitleTrack(title.id, id))
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    }
  }
  return (
    <section aria-labelledby="subs-h" className="bg-surface flex flex-col gap-3 rounded-3xl p-4">
      <h2 id="subs-h" className="font-display text-lg font-semibold">
        Subtitles
      </h2>
      <p className="text-text-2 text-sm">
        Viewers see only reviewed and uploaded subtitles. Auto drafts stay hidden until approved.
      </p>
      {data.error ? (
        <LoadError message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Loading />
      ) : open ? (
        <CueEditor
          key={open.id}
          title={title}
          track={open}
          editable={editable}
          onChange={(t) => {
            setOpen(t)
            data.reload()
          }}
          onClose={() => {
            setOpen(null)
            data.reload()
          }}
        />
      ) : (
        <>
          <TrackList
            title={title}
            data={data.data}
            editable={editable}
            onOpen={(id) => void openTrack(id)}
            onChanged={(m) => {
              setMsg(m)
              data.reload()
            }}
            onUpload={(language) => {
              setMsg(null)
              setUploadFor((u) => ({ language, n: u.n + 1 }))
            }}
          />
          {editable && data.data.asset_id && (
            <UploadForm
              key={uploadFor.n}
              initialLanguage={uploadFor.language}
              title={title}
              onDone={(text) => {
                setMsg({ kind: 'ok', text })
                data.reload()
              }}
            />
          )}
        </>
      )}
      {msg && !open && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </section>
  )
}

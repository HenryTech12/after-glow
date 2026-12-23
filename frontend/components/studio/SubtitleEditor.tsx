'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { StudioTitle, SubtitleCue } from '@/lib/api/types'

import { btn, errorText, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

/** Parses WebVTT cues (timings and text; settings and styling are dropped). */
export function parseVtt(text: string): SubtitleCue[] {
  const time = (t: string) => {
    const p = t.trim().split(':').map(Number)
    return p.length === 3 ? p[0]! * 3600 + p[1]! * 60 + p[2]! : p[0]! * 60 + p[1]!
  }
  const cues: SubtitleCue[] = []
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n')
    const i = lines.findIndex((l) => l.includes('-->'))
    if (i < 0) continue
    const [a, b] = lines[i]!.split('-->')
    cues.push({
      start: time(a!),
      end: time(b!.trim().split(/\s+/)[0]!),
      text: lines.slice(i + 1).join('\n'),
    })
  }
  return cues
}

async function load(id: string): Promise<{ cues: SubtitleCue[]; source: 'reviewed' | 'auto' }> {
  const saved = await studioApi.subtitles(id)
  if (saved.cues) return { cues: saved.cues, source: 'reviewed' }
  // No reviewed track yet: start from the auto-generated one (the sample stream's English).
  const res = await fetch('/media/sample/subs/en.vtt')
  if (!res.ok) throw new Error('Could not load the auto-generated subtitles.')
  return { cues: parseVtt(await res.text()), source: 'auto' }
}

function Editor({
  title,
  initial,
  source,
  editable,
}: {
  title: StudioTitle
  initial: SubtitleCue[]
  source: 'reviewed' | 'auto'
  editable: boolean
}) {
  const [cues, setCues] = useState(initial)
  const [state, setState] = useState(source)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const set = (i: number, c: Partial<SubtitleCue>) =>
    setCues((cs) => cs.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const save = async () => {
    setMsg(null)
    try {
      const r = await studioApi.saveSubtitles(title.id, cues)
      setCues(r.cues)
      setState('reviewed')
      setMsg({
        kind: 'ok',
        text: 'Saved as human-reviewed. Viewers now see it ahead of the auto-generated track.',
      })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-text-2 text-sm">
        English ·{' '}
        {state === 'reviewed'
          ? 'Human-reviewed'
          : 'Auto-generated draft: check it and save to mark it reviewed'}
      </p>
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
                disabled={!editable}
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
                disabled={!editable}
                onChange={(e) => set(i, { end: Number(e.target.value) })}
                className={`${input} w-24`}
              />
            </label>
            <label className="text-xs">
              Text
              <textarea
                rows={2}
                value={c.text}
                disabled={!editable}
                onChange={(e) => set(i, { text: e.target.value })}
                className={`${input} py-2`}
              />
            </label>
            {editable && (
              <button
                type="button"
                aria-label={`Delete cue ${i + 1}`}
                onClick={() => setCues((cs) => cs.filter((_, j) => j !== i))}
                className="mt-4 min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
              >
                Delete
              </button>
            )}
          </li>
        ))}
      </ol>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              const last = cues.at(-1)
              const start = last ? last.end + 0.5 : 0
              setCues((cs) => [...cs, { start, end: start + 3, text: '' }])
            }}
            className={btn}
          >
            Add cue
          </button>
          <button type="button" onClick={() => void save()} className={primary}>
            Save reviewed subtitles
          </button>
        </div>
      )}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </div>
  )
}

/** Subtitle editor (spec 7.4, 8.16): review the auto track, fix timings and text. */
export function SubtitleEditor({ title, editable }: { title: StudioTitle; editable: boolean }) {
  const data = useLoad(() => load(title.id), title.id)
  return (
    <section aria-labelledby="subs-h" className="bg-surface flex flex-col gap-3 rounded-3xl p-4">
      <h2 id="subs-h" className="font-display text-lg font-semibold">
        Subtitles
      </h2>
      {data.error ? (
        <LoadError message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Loading />
      ) : (
        <Editor
          title={title}
          initial={data.data.cues}
          source={data.data.source}
          editable={editable}
        />
      )}
    </section>
  )
}

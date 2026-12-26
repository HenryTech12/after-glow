// The subtitle rules the live API applies (backend/app/modules/subtitles/cues.py, D-073), for
// the mock Studio: cues checked when edited, read from .srt and .vtt uploads.
import type { SubtitleCue } from '@/lib/api/types'

import { MockError } from './errors.ts'

export const MAX_CUES = 20_000
export const MAX_CUE_TEXT = 300
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024

const invalid = (message: string) => new MockError(422, 'VALIDATION_ERROR', message)
const round = (n: number) => Math.round(n * 1000) / 1000

/** One cue's text: printable characters, single spaces, no blank lines. */
export function clean(text: string): string {
  return (
    text
      .normalize('NFC')
      // Control characters other than line breaks.
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
      .split('\n')
      .map((l) => l.split(/\s+/).filter(Boolean).join(' '))
      .filter(Boolean)
      .join('\n')
  )
}

/** Cues sent by Studio: numbers in range, text present and not too long, in order. */
export function checked(raw: unknown, durationSec: number): SubtitleCue[] {
  if (!Array.isArray(raw)) throw invalid('Send the cues as a list.')
  if (raw.length > MAX_CUES) throw invalid(`At most ${MAX_CUES} cues.`)
  const out: SubtitleCue[] = []
  raw.forEach((item: unknown, n) => {
    const i = n + 1
    const c = (item ?? {}) as Partial<SubtitleCue>
    if (typeof c.start !== 'number' || typeof c.end !== 'number')
      throw invalid(`Cue ${i} needs a start and an end in seconds.`)
    if (!(c.start >= 0 && c.end > c.start)) throw invalid(`Cue ${i} needs an end after its start.`)
    if (c.end > durationSec + 1) throw invalid(`Cue ${i} ends after the film does.`)
    const text = typeof c.text === 'string' ? clean(c.text) : ''
    if (!text) throw invalid(`Cue ${i} needs text.`)
    if (text.length > MAX_CUE_TEXT || text.split('\n').length > 3)
      throw invalid(`Cue ${i} is too long: keep it to three short lines.`)
    if (out.length && c.start < out.at(-1)!.start)
      throw invalid(`Cue ${i} starts before the one above it.`)
    out.push({ start: round(c.start), end: round(c.end), text })
  })
  return out
}

/** An uploaded file's text: UTF-8 (with or without BOM) or UTF-16 with a BOM, else
 * Windows-1252, which older .srt files use. */
export function decode(bytes: Uint8Array): string {
  if (bytes.length > MAX_UPLOAD_BYTES) throw invalid('Subtitle files can be at most 2 MB.')
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const TIME = String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})`
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?:\s+.*)?$`)
const TAG = /<[^>]{0,200}>|\{\\[^}]{0,200}\}/g
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
  '&lrm;': '',
  '&rlm;': '',
}

function seconds(h?: string, m?: string, s?: string, frac?: string): number {
  if (Number(m) > 59 || Number(s) > 59) throw new Error('bad time')
  return (
    Number(h ?? 0) * 3600 +
    Number(m ?? 0) * 60 +
    Number(s ?? 0) +
    Number((frac ?? '0').padEnd(3, '0')) / 1000
  )
}

function plain(text: string): string {
  let t = text.replace(TAG, '')
  for (const [k, v] of Object.entries(ENTITIES)) t = t.split(k).join(v)
  return clean(t)
}

/** Cues from an .srt or .vtt file: timings and plain text, sorted by start. */
export function parse(text: string, kind: string, durationSec: number): SubtitleCue[] {
  if (kind !== 'srt' && kind !== 'vtt') throw invalid('Upload an .srt or .vtt file.')
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (kind === 'vtt' && !lines[0]?.replace(/^\ufeff/, '').startsWith('WEBVTT'))
    throw invalid('A .vtt file starts with WEBVTT.')
  const cues: SubtitleCue[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const m = TIMING.exec(line)
    if (!m) {
      if (kind === 'vtt' && /^(NOTE|STYLE|REGION)/.test(line))
        while (i < lines.length && lines[i]!.trim()) i++
      i++
      continue
    }
    let start: number
    let end: number
    try {
      start = seconds(m[1], m[2], m[3], m[4])
      end = seconds(m[5], m[6], m[7], m[8])
    } catch {
      throw invalid(`Line ${i + 1}: that time is not valid.`)
    }
    const body: string[] = []
    i++
    while (i < lines.length && lines[i]!.trim() && !TIMING.test(lines[i]!)) body.push(lines[i++]!)
    if (end <= start) throw invalid(`Line ${i}: the cue ends before it starts.`)
    const t = plain(body.join('\n'))
    if (t) cues.push({ start: round(start), end: round(end), text: t.slice(0, MAX_CUE_TEXT) })
    if (cues.length > MAX_CUES) throw invalid(`At most ${MAX_CUES} cues.`)
  }
  if (!cues.length) throw invalid('No cues were found in that file.')
  cues.sort((a, b) => a.start - b.start || a.end - b.end)
  if (cues.at(-1)!.start > durationSec + 1)
    throw invalid('These subtitles run past the end of the film: are they for this cut?')
  return cues
}

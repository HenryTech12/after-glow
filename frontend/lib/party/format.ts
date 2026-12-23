// Times and countdowns for watch parties, in the viewer's own time zone.
import { BRAND_NAME } from '@/lib/brand'

const MIN = 60_000

/** "Tonight, 8:30 PM", "Tomorrow, 7:00 PM", "Sat 27 Dec, 7:00 PM". */
export function partyWhen(iso: string, now: number = Date.now()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((day(d) - day(new Date(now))) / 86_400_000)
  if (diffDays === 0) return `${d.getHours() >= 17 ? 'Tonight' : 'Today'}, ${time}`
  if (diffDays === 1) return `Tomorrow, ${time}`
  if (diffDays === -1) return `Yesterday, ${time}`
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
}

/** "Starts in 25 min", "Starts in 3 h 10 min", "Starts in 2 days", or "Starting now". */
export function countdown(iso: string, now: number = Date.now()): string {
  const ms = Date.parse(iso) - now
  if (ms <= 30_000) return 'Starting now'
  const mins = Math.ceil(ms / MIN)
  if (mins < 60) return `Starts in ${mins} min`
  const h = Math.floor(mins / 60)
  if (h < 24) return `Starts in ${h} h${mins % 60 ? ` ${mins % 60} min` : ''}`
  const days = Math.round(h / 24)
  return `Starts in ${days} day${days === 1 ? '' : 's'}`
}

/** "12 min in", for a live party. */
export function elapsed(iso: string, now: number = Date.now()): string {
  const mins = Math.max(0, Math.floor((now - Date.parse(iso)) / MIN))
  return mins < 60 ? `${mins} min in` : `${Math.floor(mins / 60)} h ${mins % 60} min in`
}

/** A calendar file for "Add to calendar" (RFC 5545). */
export function partyIcs(p: {
  id: string
  title: string
  host: string
  starts_at: string
  ends_at: string
  url: string
}): string {
  const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const esc = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${BRAND_NAME}//Watch party//EN`,
    'BEGIN:VEVENT',
    `UID:${p.id}@${BRAND_NAME.toLowerCase()}`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(p.starts_at)}`,
    `DTEND:${stamp(p.ends_at)}`,
    `SUMMARY:${esc(`Watch party: ${p.title}`)}`,
    `DESCRIPTION:${esc(`Hosted by ${p.host}. Join: ${p.url}`)}`,
    `URL:${p.url}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT10M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(`${p.title} starts in 10 minutes`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}

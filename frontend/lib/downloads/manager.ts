'use client'

import type { DownloadLicence, PlaybackSession } from '@/lib/api/types'

import { type DownloadItem, inWindow, isExpired, useDownloads } from './store'

// The download manager (spec 8.13): stores every file of one rendition in Cache Storage, one
// download at a time, resuming where it stopped after a pause, a reload or a lost connection.
// The service worker serves those files when the network is gone (public/sw.js).

export const DOWNLOAD_CACHE = 'afterglow-downloads'

const strip = (url: string) => {
  const u = new URL(url, window.location.origin)
  return u.pathname
}

/** Every file a media playlist lists (init segment and segments), as absolute paths. */
export function playlistFiles(playlistPath: string, text: string): string[] {
  const base = new URL(playlistPath, 'https://x.invalid')
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const map = /^#EXT-X-MAP:.*URI="([^"]+)"/.exec(line)
    if (map?.[1]) out.push(new URL(map[1], base).pathname)
    else if (!line.startsWith('#')) out.push(new URL(line, base).pathname)
  }
  return out
}

/** A master playlist holding only the downloaded rendition and its audio. */
export function offlineMaster(licence: DownloadLicence, origin: string): string {
  const p = licence.playlists
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",DEFAULT=YES,URI="${origin}${strip(p.audio)}"`,
    `#EXT-X-STREAM-INF:BANDWIDTH=${p.bandwidth},RESOLUTION=${p.resolution},CODECS="${p.video_codecs}",AUDIO="audio"`,
    `${origin}${strip(p.video)}`,
    '',
  ].join('\n')
}

/** The session the player gets for an offline copy: only what is stored on this device. */
export function offlineSession(item: DownloadItem, masterUrl: string): PlaybackSession {
  const s = item.licence.session
  const stored = new Set(item.files)
  return {
    ...s,
    expires_at: item.licence.expires_at,
    sources: [{ codec: 'h264', url: masterUrl, codecs: item.licence.playlists.video_codecs }],
    renditions: s.renditions.filter((r) => r.codec === 'h264' && r.height === item.licence.height),
    subtitles: s.subtitles.filter((t) => stored.has(strip(t.url))),
    translatable_languages: [],
  }
}

type Connection = { type?: string; addEventListener?: (t: string, f: () => void) => void }
const connection = (): Connection | undefined =>
  (navigator as Navigator & { connection?: Connection }).connection

/** Why the queue must wait, or null to go ahead. */
export function blockedBy(
  now = new Date(),
): 'waiting_network' | 'waiting_wifi' | 'scheduled' | null {
  const { prefs } = useDownloads.getState()
  if (!navigator.onLine) return 'waiting_network'
  const type = connection()?.type
  // Only browsers that report the network type can tell Wi-Fi apart; elsewhere we go ahead.
  if (prefs.wifi_only && type && type !== 'wifi' && type !== 'ethernet') return 'waiting_wifi'
  if (prefs.night && !inWindow(now.getHours(), prefs.night_start, prefs.night_end)) {
    return 'scheduled'
  }
  return null
}

let running: { id: string; abort: AbortController } | null = null
let currentUser: string | null = null

const WAITING = new Set(['queued', 'waiting_network', 'waiting_wifi', 'scheduled'])

/** Starts the next waiting download, if the conditions allow. */
export function pump(userId: string | null = currentUser) {
  currentUser = userId
  if (running || !userId || typeof window === 'undefined') return
  const store = useDownloads.getState()
  const next = store.items.find(
    (i) => i.user_id === userId && WAITING.has(i.state) && !isExpired(i, Date.now()),
  )
  if (!next) return
  const blocked = blockedBy()
  if (blocked) {
    for (const i of store.items) {
      if (i.user_id === userId && WAITING.has(i.state) && i.state !== blocked) {
        store.patch(i.licence.id, { state: blocked })
      }
    }
    return
  }
  void run(next)
}

async function run(item: DownloadItem) {
  const store = useDownloads.getState()
  const id = item.licence.id
  const abort = new AbortController()
  running = { id, abort }
  store.patch(id, { state: 'downloading', error: null })
  try {
    const cache = await caches.open(DOWNLOAD_CACHE)
    const p = item.licence.playlists
    const lists = await Promise.all(
      [p.video, p.audio].map(async (url) => {
        const res = await fetch(url, { signal: abort.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const text = await res.text()
        const path = strip(url)
        await cache.put(
          path,
          new Response(text, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }),
        )
        return [path, ...playlistFiles(path, text)]
      }),
    )
    const extras = [
      ...item.licence.session.subtitles.filter((t) => t.source === 'official').map((t) => t.url),
      ...(item.licence.session.thumbnails
        ? (item.licence.session.thumbnails.sheets ?? [item.licence.session.thumbnails.url])
        : []),
    ]
    const files = [...new Set([...lists.flat(), ...extras.map(strip)])]
    store.patch(id, { files, files_total: files.length })
    let done = 0
    let bytes = 0
    for (const path of files) {
      const hit = await cache.match(path)
      if (hit) {
        bytes += Number(hit.headers.get('Content-Length')) || (await hit.clone().blob()).size
      } else {
        const original = extras.find((e) => strip(e) === path) ?? path
        const res = await fetch(original, { signal: abort.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const blob = await res.blob()
        await cache.put(
          path,
          new Response(blob, {
            headers: {
              'Content-Type': res.headers.get('Content-Type') ?? 'application/octet-stream',
              'Content-Length': String(blob.size),
            },
          }),
        )
        bytes += blob.size
      }
      done += 1
      store.patch(id, { files_done: done, bytes_done: bytes })
    }
    store.patch(id, { state: 'done' })
    // Keep the player's code (and the HLS library it loads) cached for when the network is gone.
    void import('@/components/player/Player')
    void import('hls.js')
  } catch (err) {
    if (abort.signal.aborted) {
      store.patch(id, { state: 'paused' })
    } else if (!navigator.onLine || err instanceof TypeError) {
      store.patch(id, { state: 'waiting_network', error: null })
    } else {
      store.patch(id, { state: 'error', error: 'The download stopped. Try again.' })
    }
  } finally {
    running = null
    pump()
  }
}

export function enqueue(licence: DownloadLicence, userId: string) {
  const store = useDownloads.getState()
  const existing = store.items.find((i) => i.licence.id === licence.id)
  store.upsert({
    licence,
    user_id: userId,
    state:
      existing?.state === 'done' && existing.licence.height === licence.height ? 'done' : 'queued',
    files_done: 0,
    files_total: existing?.files_total ?? 0,
    bytes_done: 0,
    error: null,
    files: existing?.files ?? [],
    updated_at: new Date().toISOString(),
  })
  pump(userId)
}

export function pause(id: string) {
  if (running?.id === id) running.abort.abort()
  else useDownloads.getState().patch(id, { state: 'paused' })
}

export function resume(id: string) {
  useDownloads.getState().patch(id, { state: 'queued', error: null })
  pump()
}

/** Deletes a download's files, keeping any another download still uses. */
export async function removeDownload(id: string) {
  if (running?.id === id) running.abort.abort()
  const store = useDownloads.getState()
  const item = store.items.find((i) => i.licence.id === id)
  store.remove(id)
  if (!item || !('caches' in window)) return
  const keep = new Set(useDownloads.getState().items.flatMap((i) => i.files))
  const cache = await caches.open(DOWNLOAD_CACHE)
  await Promise.all(item.files.filter((f) => !keep.has(f)).map((f) => cache.delete(f)))
}

/** Resumes waiting downloads when the network, the network type or the hour changes. */
export function watchConditions(): () => void {
  const kick = () => pump()
  window.addEventListener('online', kick)
  connection()?.addEventListener?.('change', kick)
  const timer = setInterval(kick, 60_000)
  return () => {
    window.removeEventListener('online', kick)
    clearInterval(timer)
  }
}

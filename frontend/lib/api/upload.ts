// The browser side of a direct upload (spec rule 7, D-070): the file goes straight to object
// storage in parts, never through the API. Each part is hashed just before it is sent and its
// URL is signed for that SHA-256, so storage refuses bytes that changed on the way. Several
// parts go at once; each retries with backoff; a lost connection waits for the network to
// come back; a reload resumes from what storage already holds (the session lists each stored
// part's ETag and SHA-256), so nothing has to be kept in the browser.
import { ApiError, apiRequest, isLive, send } from './client'
import type { ProcessingJob, UploadSession } from './types'

const enc = encodeURIComponent
const MAX_ATTEMPTS = 6

export function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function base64FromHex(h: string): string {
  let s = ''
  for (let i = 0; i < h.length; i += 2) s += String.fromCharCode(parseInt(h.slice(i, i + 2), 16))
  return btoa(s)
}

/** The whole file's checksum, as storage computes it: SHA-256 of the parts' SHA-256s. */
export async function wholeSha256(partHexes: string[]): Promise<string> {
  const joined = new Uint8Array(partHexes.length * 32)
  partHexes.forEach((h, i) => {
    for (let j = 0; j < 32; j++) joined[i * 32 + j] = parseInt(h.slice(j * 2, j * 2 + 2), 16)
  })
  return hex(await crypto.subtle.digest('SHA-256', joined))
}

interface NetworkInformation {
  type?: string
  effectiveType?: string
  saveData?: boolean
}

/** Whether the connection looks metered (mobile data or Data Saver): warn before uploading. */
export function meteredConnection(): boolean {
  if (typeof navigator === 'undefined') return false
  const c = (navigator as Navigator & { connection?: NetworkInformation }).connection
  if (!c) return false
  return (
    c.saveData === true ||
    c.type === 'cellular' ||
    c.effectiveType === 'slow-2g' ||
    c.effectiveType === '2g' ||
    c.effectiveType === '3g'
  )
}

/** Parts in flight at once: four, three on a metered connection. */
export const parallelParts = () => (meteredConnection() ? 3 : 4)

/** Waits until the browser is online again (or the upload is paused). */
function online(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener('online', done)
      signal?.removeEventListener('abort', stop)
      resolve()
    }
    const stop = () => {
      window.removeEventListener('online', done)
      reject(signal?.reason ?? new DOMException('Paused', 'AbortError'))
    }
    window.addEventListener('online', done)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(signal.reason ?? new DOMException('Paused', 'AbortError'))
      },
      { once: true },
    )
  })
}

/** 1 s, 2 s, 4 s… up to 30 s, with jitter so parallel parts do not retry in step. */
export const backoff = (attempt: number) =>
  Math.min(30_000, 1000 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5)

export interface UploadOptions {
  signal?: AbortSignal
  /** Bytes stored so far. */
  onProgress?: (sent: number) => void
  parallel?: number
  /** Replaced in tests. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** How part PUTs are sent (replaced in tests). */
  transport?: (request: Request) => Promise<Response>
}

const live = () => isLive('/studio/uploads')

async function putPart(
  transport: (request: Request) => Promise<Response>,
  url: string,
  bytes: ArrayBuffer,
  sha: string,
  signal?: AbortSignal,
) {
  const target = new URL(
    url,
    typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
  )
  const res = await transport(
    new Request(target, {
      method: 'PUT',
      body: bytes,
      headers: { 'x-amz-checksum-sha256': base64FromHex(sha) },
      signal,
    }),
  )
  if (!res.ok) {
    throw new ApiError(res.status, 'UPLOAD_PART_FAILED', `A part was refused (${res.status}).`)
  }
  const etag = (res.headers.get('ETag') ?? '').replace(/"/g, '')
  if (!etag) throw new ApiError(502, 'UPLOAD_PART_FAILED', 'Storage did not confirm a part.')
  return etag
}

/** Whether a failed part is worth sending again (network, timeouts, server errors, an expired
 * URL); a refusal of the request itself is not. */
function retryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true
  return err.status >= 500 || err.status === 403 || err.status === 408 || err.status === 429
}

/**
 * Uploads every part storage does not hold yet, several at once, then completes the upload.
 * Pausing (aborting `signal`) keeps what is stored; calling this again with the session from
 * `startUpload` (the same file) carries on.
 */
export async function uploadFile(
  file: File,
  session: UploadSession,
  {
    signal,
    onProgress,
    parallel = parallelParts(),
    wait = pause,
    transport = (r) => send(r, live()),
  }: UploadOptions = {},
): Promise<ProcessingJob> {
  const etags = new Map<number, string>()
  const digests = new Map<number, string>()
  let sent = 0
  const sizeOf = (n: number) => Math.min(session.part_size, file.size - (n - 1) * session.part_size)
  for (const p of session.parts) {
    if (p.done && p.etag && p.sha256) {
      etags.set(p.number, p.etag)
      digests.set(p.number, p.sha256)
      sent += sizeOf(p.number)
    }
  }
  onProgress?.(sent)
  const queue = session.parts.filter((p) => !etags.has(p.number)).map((p) => p.number)

  const one = async (n: number) => {
    const start = (n - 1) * session.part_size
    // One part per worker in memory at a time (8 MB).
    const bytes = await file.slice(start, start + session.part_size).arrayBuffer()
    const sha = hex(await crypto.subtle.digest('SHA-256', bytes))
    let url: string | null = null
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted()
      try {
        if (!url) {
          const r = await apiRequest<{ parts: { number: number; url: string }[] }>(
            `/studio/uploads/${enc(session.id)}/parts`,
            { method: 'POST', body: { parts: [{ number: n, sha256: sha }] }, signal },
          )
          url = r.parts[0]!.url
        }
        etags.set(n, await putPart(transport, url, bytes, sha, signal))
        digests.set(n, sha)
        sent += bytes.byteLength
        onProgress?.(sent)
        return
      } catch (err) {
        if (signal?.aborted) throw err
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          // The network went away: wait for it, without spending an attempt.
          await online(signal)
          attempt -= 1
          continue
        }
        if (!retryable(err) || attempt >= MAX_ATTEMPTS) throw err
        // A refused signature (403) is usually an expired URL: ask for a new one.
        if (err instanceof ApiError && err.status === 403) url = null
        await wait(backoff(attempt), signal)
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(parallel, Math.max(1, queue.length)) },
    async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) await one(n)
    },
  )
  await Promise.all(workers)

  const numbers = session.parts.map((p) => p.number)
  return apiRequest<ProcessingJob>(`/studio/uploads/${enc(session.id)}/complete`, {
    method: 'POST',
    // The same key on every try: completing twice makes one job.
    idempotencyKey: `complete-${session.id}`,
    body: {
      sha256: await wholeSha256(numbers.map((n) => digests.get(n)!)),
      parts: numbers.map((n) => ({ number: n, etag: etags.get(n)! })),
    },
  })
}

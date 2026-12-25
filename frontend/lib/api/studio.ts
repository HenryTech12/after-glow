// Studio endpoints (spec 8.16) and the browser side of direct uploads (spec rule 7):
// the file goes from the browser to object storage in presigned parts, never through the API.
import { ApiError, apiGet, apiRequest, send } from './client'
import type {
  AuditEntry,
  ExpiringLicence,
  ModerationReport,
  ProcessingJob,
  StudioCollection,
  StudioOverview,
  StudioRole,
  StudioTitle,
  StudioUser,
  SubtitleCue,
  TitleRights,
  TitleStatus,
  UploadSession,
} from './types'

const enc = encodeURIComponent

export const studioApi = {
  /** The live API adds the two-step state; the mock has none (its preview needs no MFA). */
  me: () =>
    apiGet<{
      roles: StudioRole[]
      mfa_enabled?: boolean
      mfa_fresh?: boolean
      mfa_backup_codes_left?: number
    }>('/studio/me'),
  mfaSetup: () =>
    apiRequest<{ secret: string; otpauth_uri: string }>('/auth/mfa/totp/setup', { method: 'POST' }),
  /** Turns two-step sign-in on; the ten backup codes are returned this once (D-066). */
  mfaEnable: (code: string) =>
    apiRequest<{ backup_codes: string[] }>('/auth/mfa/totp/enable', {
      method: 'POST',
      body: { code },
    }),
  /** An authenticator code, or a backup code (XXXX-XXXX). */
  mfaVerify: (code: string) =>
    apiRequest<void>('/auth/mfa/verify', { method: 'POST', body: { code } }),
  /** Ten new backup codes for a fresh authenticator code; the old ones stop working. */
  mfaBackupCodes: (code: string) =>
    apiRequest<{ backup_codes: string[] }>('/auth/mfa/backup-codes', {
      method: 'POST',
      body: { code },
    }),
  previewRole: (role: 'admin' | 'creator') =>
    apiRequest<{ roles: StudioRole[] }>('/studio/preview-role', { method: 'POST', body: { role } }),
  overview: () => apiGet<StudioOverview>('/studio/overview'),
  titles: (q: { q?: string; status?: TitleStatus | '' } = {}) =>
    apiGet<{ items: StudioTitle[] }>('/studio/titles', {
      q: q.q || undefined,
      status: q.status || undefined,
    }),
  title: (id: string) => apiGet<StudioTitle>(`/studio/titles/${enc(id)}`),
  create: (body: { title: string; kind: 'movie' | 'series' }) =>
    apiRequest<StudioTitle>('/studio/titles', { method: 'POST', body }),
  update: (id: string, body: Partial<StudioTitle>) =>
    apiRequest<StudioTitle>(`/studio/titles/${enc(id)}`, { method: 'PATCH', body }),
  remove: (id: string) => apiRequest<void>(`/studio/titles/${enc(id)}`, { method: 'DELETE' }),
  rights: (id: string, body: TitleRights) =>
    apiRequest<StudioTitle>(`/studio/titles/${enc(id)}/rights`, { method: 'PUT', body }),
  status: (id: string, body: { status: TitleStatus; publish_at?: string; note?: string }) =>
    apiRequest<StudioTitle>(`/studio/titles/${enc(id)}/status`, { method: 'POST', body }),
  subtitles: (id: string) =>
    apiGet<{ cues: SubtitleCue[] | null }>(`/studio/titles/${enc(id)}/subtitles`),
  saveSubtitles: (id: string, cues: SubtitleCue[]) =>
    apiRequest<{ cues: SubtitleCue[] }>(`/studio/titles/${enc(id)}/subtitles`, {
      method: 'PUT',
      body: { cues },
    }),
  jobs: () => apiGet<{ items: ProcessingJob[] }>('/studio/jobs'),
  retry: (id: string) =>
    apiRequest<ProcessingJob>(`/studio/jobs/${enc(id)}/retry`, { method: 'POST' }),
  expiring: (days = 30) =>
    apiGet<{ items: ExpiringLicence[] }>('/studio/licences/expiring', { days }),
  collections: () => apiGet<{ items: StudioCollection[] }>('/studio/collections'),
  saveCollection: (id: string, body: Partial<StudioCollection>) =>
    apiRequest<StudioCollection>(`/studio/collections/${enc(id)}`, { method: 'PATCH', body }),
  moveCollection: (id: string, direction: 'up' | 'down') =>
    apiRequest<{ items: StudioCollection[] }>(`/studio/collections/${enc(id)}/move`, {
      method: 'POST',
      body: { direction },
    }),
  users: () => apiGet<{ items: StudioUser[] }>('/studio/users'),
  setRoles: (id: string, roles: StudioRole[]) =>
    apiRequest<StudioUser>(`/studio/users/${enc(id)}/roles`, { method: 'PUT', body: { roles } }),
  moderation: () => apiGet<{ items: ModerationReport[] }>('/studio/moderation'),
  moderate: (id: string, action: 'remove' | 'dismiss') =>
    apiRequest<ModerationReport>(`/studio/moderation/${enc(id)}`, {
      method: 'POST',
      body: { action },
    }),
  audit: () => apiGet<{ items: AuditEntry[] }>('/studio/audit'),
}

export const ALLOWED_VIDEO_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/x-matroska',
  'video/webm',
]
export const MAX_VIDEO_BYTES = 50 * 1024 ** 3

/** Reads a video file's duration and size in the browser before anything is uploaded. */
export function probeVideo(
  file: File,
): Promise<{ duration_sec: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    const done = () => URL.revokeObjectURL(url)
    v.onloadedmetadata = () => {
      done()
      resolve({ duration_sec: v.duration, width: v.videoWidth, height: v.videoHeight })
    }
    v.onerror = () => {
      done()
      reject(new Error('That file did not open as a video.'))
    }
    v.src = url
  })
}

/** SHA-256 of a whole file, read in slices so a large file never sits in memory at once. */
export async function sha256File(
  file: File,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  // Web Crypto has no streaming digest, so slices are hashed and the slice hashes hashed again
  // (a two-level tree; the server computes the same with the same slice size).
  const SLICE = 16 * 1024 * 1024
  const parts: Uint8Array[] = []
  for (let at = 0; at < file.size || at === 0; at += SLICE) {
    const buf = await file.slice(at, at + SLICE).arrayBuffer()
    parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)))
    onProgress?.(Math.min(1, (at + SLICE) / Math.max(1, file.size)))
    if (file.size === 0) break
  }
  const joined = new Uint8Array(parts.length * 32)
  parts.forEach((p, i) => joined.set(p, i * 32))
  const top = new Uint8Array(await crypto.subtle.digest('SHA-256', joined))
  return [...top].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const keyFor = (id: string) => `afterglow:upload-etags:${id}`

/**
 * Uploads every part that is not done yet, straight to storage, then completes the upload.
 * ETags are kept per upload in localStorage, so a reload or a lost connection resumes.
 */
export async function uploadParts(
  file: File,
  session: UploadSession,
  sha256: string,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (sent: number) => void } = {},
): Promise<ProcessingJob> {
  const stored = JSON.parse(localStorage.getItem(keyFor(session.id)) ?? '{}') as Record<
    string,
    string
  >
  let sent = session.parts.filter((p) => p.done && stored[p.number]).length * session.part_size
  onProgress?.(Math.min(sent, file.size))
  for (const part of session.parts) {
    if (part.done && stored[part.number]) continue
    const start = (part.number - 1) * session.part_size
    const blob = file.slice(start, start + session.part_size)
    // One part (8 MB) in memory at a time.
    const bytes = await blob.arrayBuffer()
    let attempt = 0
    for (;;) {
      try {
        const res = await send(
          new Request(new URL(part.url, window.location.origin), {
            method: 'PUT',
            body: bytes,
            signal,
          }),
        )
        if (!res.ok)
          throw new ApiError(
            res.status,
            'UPLOAD_PART_FAILED',
            `Part ${part.number} failed (${res.status}).`,
          )
        stored[part.number] = (res.headers.get('ETag') ?? '').replace(/"/g, '')
        localStorage.setItem(keyFor(session.id), JSON.stringify(stored))
        break
      } catch (err) {
        attempt += 1
        if (signal?.aborted || attempt >= 4 || (err instanceof ApiError && err.status < 500))
          throw err
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
      }
    }
    sent += bytes.byteLength
    onProgress?.(Math.min(sent, file.size))
  }
  const job = await apiRequest<ProcessingJob>(`/studio/uploads/${enc(session.id)}/complete`, {
    method: 'POST',
    idempotencyKey: `complete-${session.id}`,
    body: {
      sha256,
      parts: session.parts.map((p) => ({ number: p.number, etag: stored[p.number] })),
    },
  })
  localStorage.removeItem(keyFor(session.id))
  return job
}

export const startUpload = (body: {
  title_id: string
  filename: string
  size: number
  type: string
  duration_sec: number
  width: number
  height: number
}) => apiRequest<UploadSession>('/studio/uploads', { method: 'POST', body })

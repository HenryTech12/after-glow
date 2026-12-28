// Studio endpoints (spec 8.16) and the browser side of direct uploads (spec rule 7):
// the file goes from the browser to object storage in presigned parts, never through the API.
import { apiGet, apiRequest } from './client'
import type {
  EpisodeStatus,
  AuditEntry,
  BlockedWord,
  BlockedWordTest,
  CircleBan,
  CircleQueueItem,
  ExpiringLicence,
  ModerationReport,
  PartyQueueItem,
  ProcessingJob,
  RightsBasis,
  StudioCollection,
  ProducerDashboard,
  StudioOverview,
  StudioRole,
  StudioSubtitleDetail,
  StudioSubtitles,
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
  /** The API's readiness checks (deployed builds' System health page, D-099). */
  ready: () =>
    apiGet<{
      status: string
      checks: {
        database: 'ok' | 'down'
        redis: 'ok' | 'down'
        worker: 'ok' | 'stale' | 'missing' | 'unknown'
      }
    }>('/health/ready'),
  dashboard: (days: 7 | 28 | 90) => apiGet<ProducerDashboard>('/studio/dashboard', { days }),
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
  /** An episode's release (D-079): draft, scheduled (with a future time) or published. */
  releaseEpisode: (
    id: string,
    episode: string,
    body: { status: EpisodeStatus; publish_at?: string | null },
  ) =>
    apiRequest<StudioTitle>(`/studio/titles/${enc(id)}/episodes/${enc(episode)}/release`, {
      method: 'PUT',
      body,
    }),
  // Subtitles (D-073): auto drafts from speech-to-text, reviewed here before viewers see them.
  subtitles: (id: string) => apiGet<StudioSubtitles>(`/studio/titles/${enc(id)}/subtitles`),
  subtitleTrack: (id: string, track: string) =>
    apiGet<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}`),
  /** Saves edited cues on the version they were made on (a newer save wins: 409). */
  saveSubtitles: (id: string, track: string, cues: SubtitleCue[], version: number) =>
    apiRequest<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}`, {
      method: 'PUT',
      body: { cues, version },
    }),
  approveSubtitles: (id: string, track: string, version: number) =>
    apiRequest<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}/approve`, {
      method: 'POST',
      body: { version },
    }),
  withdrawSubtitles: (id: string, track: string) =>
    apiRequest<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}/withdraw`, {
      method: 'POST',
    }),
  retrySubtitles: (id: string, track: string) =>
    apiRequest<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}/retry`, {
      method: 'POST',
    }),
  /** An .srt or .vtt file, base64: its encoding is worked out on the server. */
  uploadSubtitles: (
    id: string,
    body: { language: string; label?: string; format: 'srt' | 'vtt'; data: string },
  ) =>
    apiRequest<StudioSubtitleDetail>(`/studio/titles/${enc(id)}/subtitles`, {
      method: 'POST',
      body,
    }),
  deleteSubtitles: (id: string, track: string) =>
    apiRequest<void>(`/studio/titles/${enc(id)}/subtitles/${enc(track)}`, { method: 'DELETE' }),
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
  // Movie Circles moderation (D-077).
  circleQueue: (state: 'open' | 'held' | 'hidden') =>
    apiGet<{ items: CircleQueueItem[] }>('/studio/moderation/comments', { state }),
  moderateComment: (id: string, action: 'hide' | 'restore' | 'dismiss', note = '') =>
    apiRequest<CircleQueueItem>(`/studio/moderation/comments/${enc(id)}`, {
      method: 'POST',
      body: { action, note },
    }),
  // Party chat that people reported (D-084).
  partyQueue: (state: 'open' | 'held' | 'hidden') =>
    apiGet<{ items: PartyQueueItem[] }>('/studio/moderation/party-messages', { state }),
  moderatePartyMessage: (id: string, action: 'hide' | 'restore' | 'dismiss', note = '') =>
    apiRequest<PartyQueueItem>(`/studio/moderation/party-messages/${enc(id)}`, {
      method: 'POST',
      body: { action, note },
    }),
  circleBans: () => apiGet<{ items: CircleBan[] }>('/studio/moderation/bans'),
  blockedWords: () => apiGet<{ items: BlockedWord[] }>('/studio/moderation/blocked-words'),
  addBlockedWord: (word: string, language: string) =>
    apiRequest<BlockedWord>('/studio/moderation/blocked-words', {
      method: 'POST',
      body: { word, language },
    }),
  removeBlockedWord: (word: string) =>
    apiRequest<void>(`/studio/moderation/blocked-words/${enc(word)}`, { method: 'DELETE' }),
  testBlockedWords: (text: string, word = '') =>
    apiRequest<BlockedWordTest>('/studio/moderation/blocked-words/test', {
      method: 'POST',
      body: { text, word },
    }),
  banAuthor: (comment_id: string, days: number, reason: string) =>
    apiRequest<CircleBan>('/studio/moderation/bans', {
      method: 'POST',
      body: { comment_id, days, reason },
    }),
  liftBan: (id: string) =>
    apiRequest<void>(`/studio/moderation/bans/${enc(id)}`, { method: 'DELETE' }),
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

export const startUpload = (body: {
  title_id: string
  /** Required for a series: the episode this video is the cut of (D-079). */
  episode_id?: string
  filename: string
  size: number
  type: string
  duration_sec: number
  width: number
  height: number
  rights_basis: RightsBasis
  rights_confirmed: boolean
}) => apiRequest<UploadSession>('/studio/uploads', { method: 'POST', body })

export const cancelUpload = (id: string) =>
  apiRequest<void>(`/studio/uploads/${enc(id)}`, { method: 'DELETE' })

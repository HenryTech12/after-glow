// Movie Circles endpoints (spec 8.8), loaded only where circles show.
import { apiGet, apiRequest } from './client'
import type {
  BlockedPerson,
  CircleComment,
  CircleThread,
  CircleWindow,
  Clip,
  RealtimeEvents,
  CircleReportReason,
} from './types'

const enc = encodeURIComponent

export const circlesApi = {
  window: (
    titleId: string,
    q: {
      to: number
      from?: number
      thread?: CircleThread
      episode_id?: string | null
      /** Every comment in the film: only once the viewer has finished it. */
      all?: boolean
      /** The viewer said "I've finished" (or reached 90%) on this device. */
      finished?: boolean
    },
    signal?: AbortSignal,
  ) =>
    apiGet<CircleWindow>(
      `/circles/${enc(titleId)}`,
      {
        to: Math.floor(q.to),
        from: q.from === undefined ? undefined : Math.floor(q.from),
        thread: q.thread,
        episode_id: q.episode_id ?? undefined,
        all: q.all || undefined,
        finished: q.finished || undefined,
      },
      signal,
    ),
  post: (
    titleId: string,
    body: {
      text: string
      movie_time_sec: number
      spoiler: boolean
      thread: CircleThread
      episode_id: string | null
    },
  ) => apiRequest<CircleComment>(`/circles/${enc(titleId)}/comments`, { method: 'POST', body }),
  like: (id: string, on: boolean) =>
    apiRequest<{ likes: number; liked: boolean }>(`/circles/comments/${enc(id)}/like`, {
      method: on ? 'PUT' : 'DELETE',
    }),
  remove: (id: string) => apiRequest<void>(`/circles/comments/${enc(id)}`, { method: 'DELETE' }),
  react: (
    titleId: string,
    body: { counts: Record<string, number>; at_sec: number; episode_id: string | null },
  ) => apiRequest<void>(`/circles/${enc(titleId)}/reactions`, { method: 'POST', body }),
  /** The polling fallback of the realtime channel. */
  events: (titleId: string, since: string | undefined, at: number) =>
    apiGet<RealtimeEvents>(`/circles/${enc(titleId)}/events`, { since, at: Math.floor(at) }),
  report: (id: string, reason: CircleReportReason, note = '') =>
    apiRequest<void>(`/circles/comments/${enc(id)}/report`, {
      method: 'POST',
      body: { reason, note },
    }),
  blockAuthor: (id: string) =>
    apiRequest<BlockedPerson>(`/circles/comments/${enc(id)}/block-author`, { method: 'POST' }),
  blocks: (signal?: AbortSignal) =>
    apiGet<{ items: BlockedPerson[] }>('/me/blocks', undefined, signal),
  unblock: (id: string) => apiRequest<void>(`/me/blocks/${enc(id)}`, { method: 'DELETE' }),
}

export const clipsApi = {
  create: (body: {
    title_id: string
    episode_id: string | null
    start_sec: number
    end_sec: number
    caption: string
  }) => apiRequest<Clip>('/clips', { method: 'POST', body }),
  get: (id: string, signal?: AbortSignal) => apiGet<Clip>(`/clips/${enc(id)}`, undefined, signal),
  mine: (signal?: AbortSignal) => apiGet<{ items: Clip[] }>('/clips/mine', undefined, signal),
  remove: (id: string) => apiRequest<void>(`/clips/${enc(id)}`, { method: 'DELETE' }),
}

// Movie Circles endpoints (spec 8.8), loaded only where circles show.
import { apiGet, apiRequest } from './client'
import type { CircleComment, CircleThread, CircleWindow, Clip } from './types'

const enc = encodeURIComponent

export const circlesApi = {
  window: (
    titleId: string,
    q: {
      to: number
      from?: number
      thread?: CircleThread
      episode_id?: string | null
      unlocked?: boolean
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
        unlocked: q.unlocked,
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
  react: (titleId: string, counts: Record<string, number>) =>
    apiRequest<void>(`/circles/${enc(titleId)}/reactions`, { method: 'POST', body: { counts } }),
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

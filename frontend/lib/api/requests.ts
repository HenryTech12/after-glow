// Film requests (D3, D-092): an account asks for a film; the Studio sees the demand.
import { apiGet, apiRequest } from './client'
import type { DemandDashboard, FilmRequest } from './types'

export type DemandPeriod = '7' | '28' | '90' | 'all'

export const requestsApi = {
  create: (body: { title_text?: string; title_id?: string; year?: number | null; note?: string }) =>
    apiRequest<FilmRequest>('/requests', { method: 'POST', body }),
  mine: (titleId?: string) =>
    apiGet<{ items: FilmRequest[] }>('/requests', titleId ? { title_id: titleId } : undefined),
  withdraw: (id: string) =>
    apiRequest<void>(`/requests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  demand: (q: { days: DemandPeriod; status?: 'open' | 'linked' | 'declined'; q?: string }) =>
    apiGet<DemandDashboard>('/studio/requests', {
      days: q.days,
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { q: q.q } : {}),
    }),
  link: (key: string, titleId: string) =>
    apiRequest<{ requests: number }>('/studio/requests/link', {
      method: 'POST',
      body: { key, title_id: titleId },
    }),
  decline: (key: string, reason: string) =>
    apiRequest<{ requests: number }>('/studio/requests/decline', {
      method: 'POST',
      body: { key, reason },
    }),
  reopen: (key: string) =>
    apiRequest<{ requests: number }>('/studio/requests/reopen', { method: 'POST', body: { key } }),
}

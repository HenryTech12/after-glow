// Download licence endpoints (spec 8.13), used only by the Downloads page.
import { apiGet, apiRequest } from './client'
import type { DownloadLicence, DownloadOption } from './types'

const enc = encodeURIComponent

export const downloadsApi = {
  list: (signal?: AbortSignal) =>
    apiGet<{ items: DownloadLicence[] }>('/downloads', undefined, signal),
  options: (titleId: string, signal?: AbortSignal) =>
    apiGet<{ items: DownloadOption[] }>(`/downloads/options/${enc(titleId)}`, undefined, signal),
  create: (body: { title_id: string; episode_id: string | null; height: number }) =>
    apiRequest<DownloadLicence>('/downloads', { method: 'POST', body }),
  renew: (id: string) =>
    apiRequest<DownloadLicence>(`/downloads/${enc(id)}/renew`, { method: 'POST' }),
  remove: (id: string) => apiRequest<void>(`/downloads/${enc(id)}`, { method: 'DELETE' }),
}

// Producer trust (P4, D-122 to D-127). Viewers report pirated copies; producers watermark their
// titles and request takedowns; staff work the takedown queue and the YouTube suspects; admins
// trace a watermark code to its session and account. Every rule is on the server.
import { apiGet, apiRequest } from './client'
import type {
  Appeal,
  AppealPage,
  AppealView,
  MonitorHit,
  MonitorStatus,
  PiracyPlatform,
  TakedownCase,
  TakedownDetail,
  TakedownNotice,
  TakedownPage,
  TakedownStatus,
  TitleProtection,
  TraceAccount,
  TraceResult,
} from './types'

const enc = encodeURIComponent

function query(params: Record<string, string | boolean | undefined | null>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  const s = q.toString()
  return s ? `?${s}` : ''
}

export const protectionApi = {
  // The holder, by the emailed link (no sign-in: a suspended account can't sign in).
  appeal: (token: string) => apiGet<AppealView>(`/appeals/${enc(token)}`),
  sendAppeal: (token: string, message: string) =>
    apiRequest<AppealView>(`/appeals/${enc(token)}`, { method: 'POST', body: { message } }),
  appeals: (status: 'open' | 'decided', cursor?: string | null) =>
    apiGet<AppealPage>(`/studio/protection/appeals${query({ status, cursor })}`),
  decideAppeal: (id: string, outcome: 'upheld' | 'overturned', note: string) =>
    apiRequest<Appeal>(`/studio/protection/appeals/${enc(id)}/decide`, {
      method: 'POST',
      body: { outcome, note },
    }),

  report: (body: {
    title_id: string
    url: string
    platform?: PiracyPlatform | null
    note?: string
  }) =>
    apiRequest<{ received: boolean; platform: PiracyPlatform }>('/piracy-reports', {
      method: 'POST',
      body,
    }),

  trace: (code: string) =>
    apiRequest<TraceResult>('/studio/protection/trace', { method: 'POST', body: { code } }),
  account: (userId: string) => apiGet<TraceAccount>(`/studio/protection/accounts/${enc(userId)}`),
  restrict: (
    userId: string,
    body: { block_premieres: boolean; suspend: boolean; reason: string; code?: string | null },
  ) =>
    apiRequest<TraceAccount>(`/studio/protection/accounts/${enc(userId)}/restrict`, {
      method: 'POST',
      body,
    }),
  lift: (userId: string, body: { premieres: boolean; suspension: boolean; note?: string }) =>
    apiRequest<TraceAccount>(`/studio/protection/accounts/${enc(userId)}/lift`, {
      method: 'POST',
      body,
    }),

  titleProtection: (titleId: string) =>
    apiGet<TitleProtection>(`/studio/titles/${enc(titleId)}/protection`),
  setTitleProtection: (titleId: string, watermark_always: boolean) =>
    apiRequest<TitleProtection>(`/studio/titles/${enc(titleId)}/protection`, {
      method: 'PUT',
      body: { watermark_always },
    }),

  takedowns: (
    filters: {
      status?: TakedownStatus
      platform?: PiracyPlatform
      title_id?: string
      open_only?: boolean
      cursor?: string | null
    } = {},
  ) => apiGet<TakedownPage>(`/studio/takedowns${query(filters)}`),
  requestTakedown: (body: {
    title_id: string
    url: string
    platform?: PiracyPlatform | null
    note?: string
  }) => apiRequest<TakedownCase>('/studio/takedowns', { method: 'POST', body }),
  takedown: (id: string) => apiGet<TakedownDetail>(`/studio/takedowns/${enc(id)}`),
  setStatus: (id: string, status: TakedownStatus, note = '') =>
    apiRequest<TakedownDetail>(`/studio/takedowns/${enc(id)}/status`, {
      method: 'POST',
      body: { status, note },
    }),
  addNote: (id: string, note: string) =>
    apiRequest<TakedownDetail>(`/studio/takedowns/${enc(id)}/notes`, {
      method: 'POST',
      body: { note },
    }),
  notice: (id: string) => apiGet<TakedownNotice>(`/studio/takedowns/${enc(id)}/notice`),
  noticeCopied: (id: string) =>
    apiRequest<void>(`/studio/takedowns/${enc(id)}/notice-copied`, { method: 'POST' }),

  monitor: () => apiGet<MonitorStatus>('/studio/monitor'),
  hits: (status: MonitorHit['status'] = 'new', cursor?: string | null) =>
    apiGet<{ items: MonitorHit[]; next_cursor: string | null }>(
      `/studio/monitor/hits${query({ status, cursor })}`,
    ),
  dismissHit: (id: string) =>
    apiRequest<MonitorHit>(`/studio/monitor/hits/${enc(id)}/dismiss`, { method: 'POST' }),
  openCase: (id: string) =>
    apiRequest<MonitorHit>(`/studio/monitor/hits/${enc(id)}/open-case`, { method: 'POST' }),
  runMonitor: () => apiRequest<{ queued: boolean }>('/studio/monitor/run', { method: 'POST' }),
}

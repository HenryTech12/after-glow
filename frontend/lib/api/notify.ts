// Web push and email endpoints (Increment 12, D-142 to D-146). Imported only where they are
// used (settings, the preference centre, the Studio), never on a page's first load.
import { apiGet, apiRequest } from './client'
import type {
  EmailPrefs,
  EmailQueueStatus,
  EmailStatus,
  PushConfig,
  PushSubscriptionInfo,
} from './types'

const enc = encodeURIComponent

export interface PushSubscribeBody {
  endpoint: string
  keys: { p256dh: string; auth: string }
  data_saver_ok: boolean
}

export const notifyApi = {
  pushConfig: (signal?: AbortSignal) => apiGet<PushConfig>('/push/config', undefined, signal),
  pushSubscriptions: (endpoint?: string, signal?: AbortSignal) =>
    apiGet<{ items: PushSubscriptionInfo[] }>(
      '/push/subscriptions',
      endpoint ? { endpoint } : undefined,
      signal,
    ),
  subscribe: (body: PushSubscribeBody) =>
    apiRequest<{ items: PushSubscriptionInfo[] }>('/push/subscriptions', {
      method: 'POST',
      body,
    }),
  unsubscribe: (endpoint: string) =>
    apiRequest<{ items: PushSubscriptionInfo[] }>('/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint },
    }),
  removeSubscription: (id: string) =>
    apiRequest<{ items: PushSubscriptionInfo[] }>(`/push/subscriptions/${enc(id)}`, {
      method: 'DELETE',
    }),

  // The preference centre: the email's signed link is the whole authority (no sign-in).
  emailPrefs: (token: string, signal?: AbortSignal) =>
    apiGet<EmailPrefs>('/email/preferences', { token }, signal),
  saveEmailPrefs: (token: string, email: Record<string, boolean>) =>
    apiRequest<EmailPrefs>(`/email/preferences?token=${enc(token)}`, {
      method: 'PUT',
      body: { email },
    }),
  unsubscribeAll: (token: string) =>
    apiRequest<{ scope: string; unsubscribed: string[] }>(
      `/email/unsubscribe?token=${enc(token)}`,
      { method: 'POST', body: {} },
    ),

  emailStatus: (signal?: AbortSignal) => apiGet<EmailStatus>('/me/email-status', undefined, signal),
  resumeEmail: () =>
    apiRequest<EmailStatus>('/me/email-status/resume', { method: 'POST', body: {} }),
  studioEmail: (signal?: AbortSignal) =>
    apiGet<EmailQueueStatus>('/studio/email', undefined, signal),

  notMe: (token: string) =>
    apiRequest<{ signed_out: boolean; reset_sent: boolean }>('/auth/not-me', {
      method: 'POST',
      body: { token },
    }),
}

// Monetisation (P2, D-107 to D-113): Premium, checkout through Paystack, premiere tickets,
// house ads and their Studio pages. The browser never confirms a payment: it sends back only
// the reference Paystack returned with, and the API checks it with Paystack itself.
import { API_MODE, apiGet, ApiError, apiRequest, isLive, readError, send } from './client'
import type {
  AdDay,
  AdEvent,
  AdImageUpload,
  AdIn,
  BillingMe,
  BillingOffers,
  BillingPayment,
  BillingSubscription,
  Checkout,
  CheckoutIn,
  HouseAd,
  Premiere,
  PremiereAccess,
  PremiereIn,
  RefundOut,
  StudioAd,
  StudioPayments,
} from './types'

const enc = encodeURIComponent

/** A fresh key per checkout attempt: a double tap or a retry reuses it, a new attempt does not. */
export function checkoutKey(): string {
  return crypto.randomUUID()
}

export const billingApi = {
  offers: () => apiGet<BillingOffers>('/billing/offers'),
  checkout: (body: CheckoutIn, key: string) =>
    apiRequest<Checkout>('/billing/checkout', { method: 'POST', body, idempotencyKey: key }),
  /** `preview` is the preview checkout's answer; the live API takes the reference alone. */
  verify: (reference: string, preview?: { outcome: 'success' | 'failed'; channel: string }) =>
    apiRequest<BillingPayment>('/billing/verify', {
      method: 'POST',
      body: API_MODE === 'mock' && preview ? { reference, ...preview } : { reference },
    }),
  me: () => apiGet<BillingMe>('/billing/me'),
  cancel: () => apiRequest<BillingSubscription>('/billing/subscription/cancel', { method: 'POST' }),
  premiereAccess: (title: string, partyId?: string) =>
    apiGet<PremiereAccess>(
      `/premieres/${enc(title)}/access`,
      partyId ? { party: partyId } : undefined,
    ),
  banner: (slot: 'title' | 'home') => apiGet<HouseAd | null>('/ads/banner', { slot }),
  /** Counted once per showing; a lost event is not worth a retry. */
  adEvent: (token: string, event: AdEvent) =>
    apiRequest<void>('/ads/events', { method: 'POST', body: { token, event } }).catch(
      () => undefined,
    ),

  // Studio
  payments: (q: { status?: string; purpose?: string; q?: string; cursor?: string }) =>
    apiGet<StudioPayments>('/studio/payments', q),
  refund: (id: string, body: { amount_kobo?: number; reason: string; end_access: boolean }) =>
    apiRequest<RefundOut>(`/studio/payments/${enc(id)}/refund`, { method: 'POST', body }),
  premiere: (titleId: string) => apiGet<Premiere | null>(`/studio/titles/${enc(titleId)}/premiere`),
  setPremiere: (titleId: string, body: PremiereIn) =>
    apiRequest<Premiere>(`/studio/titles/${enc(titleId)}/premiere`, { method: 'PUT', body }),
  removePremiere: (titleId: string) =>
    apiRequest<void>(`/studio/titles/${enc(titleId)}/premiere`, { method: 'DELETE' }),
  ads: () => apiGet<StudioAd[]>('/studio/ads'),
  createAd: (body: AdIn) => apiRequest<StudioAd>('/studio/ads', { method: 'POST', body }),
  updateAd: (id: string, body: Partial<AdIn> & { status?: StudioAd['status'] }) =>
    apiRequest<StudioAd>(`/studio/ads/${enc(id)}`, { method: 'PATCH', body }),
  deleteAd: (id: string) => apiRequest<void>(`/studio/ads/${enc(id)}`, { method: 'DELETE' }),
  adStats: (id: string, days = 30) => apiGet<AdDay[]>(`/studio/ads/${enc(id)}/stats`, { days }),
  /** Signs a PUT for the picture, sends it straight to storage, then asks for the conversion. */
  uploadAdImage: async (id: string, file: File): Promise<StudioAd> => {
    const data = await file.arrayBuffer()
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    const sha256 = btoa(String.fromCharCode(...digest))
    const path = `/studio/ads/${enc(id)}/image/upload`
    const signed = await apiRequest<AdImageUpload>(path, {
      method: 'POST',
      body: { content_type: file.type, size: file.size, sha256 },
    })
    const target = new URL(
      signed.url,
      typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
    )
    const put = await send(
      new Request(target, { method: 'PUT', body: data, headers: signed.headers }),
      isLive(path),
    )
    if (!put.ok) {
      const err = await readError(put)
      throw new ApiError(put.status, err.code, 'The picture could not be uploaded. Try again.')
    }
    return apiRequest<StudioAd>(`/studio/ads/${enc(id)}/image`, {
      method: 'POST',
      body: { key: signed.key },
    })
  },
}

/** ₦1,500 or ₦1,500.50, from kobo: the API's own rounding (prices.naira). */
export function naira(kobo: number): string {
  const whole = Math.floor(kobo / 100)
  const rest = kobo % 100
  return `₦${whole.toLocaleString('en-NG')}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`
}

export const CHANNEL_LABELS: Record<string, string> = {
  card: 'Card',
  bank_transfer: 'Bank transfer',
  ussd: 'USSD',
}

// Producer payouts (P3, D-114 to D-121). Producers add a bank account (Paystack checks the name
// first; a change waits a few days and the producer is emailed), see their balance and download
// statements. Admins prepare a month's run, review it and approve it by its digest; the API
// sends the transfers. Every amount is worked out on the server: this file only shows it.
import { apiFile, apiGet, apiRequest } from './client'
import type {
  AccountResolved,
  AdRevenue,
  AdRevenueIn,
  PayoutAccount,
  PayoutBank,
  PayoutBlock,
  PayoutLineStatus,
  PayoutRun,
  PayoutRunDetail,
  PayoutsMe,
  PayoutTransferStatus,
  WatchFlag,
  WatchFlagReason,
} from './types'

const P = '/studio/payouts'
const enc = encodeURIComponent

export const payoutsApi = {
  me: () => apiGet<PayoutsMe>(`${P}/me`),
  banks: () => apiGet<PayoutBank[]>(`${P}/banks`),
  resolve: (bank_code: string, account_number: string) =>
    apiRequest<AccountResolved>(`${P}/account/resolve`, {
      method: 'POST',
      body: { bank_code, account_number },
    }),
  confirm: (token: string, password: string) =>
    apiRequest<PayoutAccount>(`${P}/account/confirm`, {
      method: 'POST',
      body: { token, password },
    }),
  cancelChange: () => apiRequest<void>(`${P}/account/pending`, { method: 'DELETE' }),
  statement: (lineId: string, format: 'csv' | 'pdf') =>
    apiFile(`${P}/statements/${enc(lineId)}.${format}`),

  // Admins
  runs: () => apiGet<PayoutRun[]>(`${P}/runs`),
  run: (id: string) => apiGet<PayoutRunDetail>(`${P}/runs/${enc(id)}`),
  prepare: (month: string) =>
    apiRequest<PayoutRunDetail>(`${P}/runs`, { method: 'POST', body: { month } }),
  approve: (id: string, digest: string) =>
    apiRequest<PayoutRunDetail>(`${P}/runs/${enc(id)}/approve`, {
      method: 'POST',
      body: { digest },
    }),
  discard: (id: string) => apiRequest<void>(`${P}/runs/${enc(id)}`, { method: 'DELETE' }),
  exportAll: () => apiFile(`${P}/export.csv`),
  adRevenue: () => apiGet<AdRevenue[]>(`${P}/ad-revenue`),
  addAdRevenue: (body: AdRevenueIn) =>
    apiRequest<AdRevenue>(`${P}/ad-revenue`, { method: 'POST', body }),
  removeAdRevenue: (id: string) =>
    apiRequest<void>(`${P}/ad-revenue/${enc(id)}`, { method: 'DELETE' }),
  flags: (month: string) => apiGet<WatchFlag[]>(`${P}/flags`, { month }),
  flag: (session_id: string, note: string) =>
    apiRequest<{ status: string }>(`${P}/flags`, { method: 'POST', body: { session_id, note } }),
  clearFlag: (sessionId: string, reason: WatchFlagReason, note: string) =>
    apiRequest<{ status: string }>(`${P}/flags/${enc(sessionId)}/${enc(reason)}/clear`, {
      method: 'POST',
      body: { note },
    }),
  blocklist: () => apiGet<PayoutBlock[]>(`${P}/blocklist`),
  block: (user_id: string, reason: string) =>
    apiRequest<{ status: string }>(`${P}/blocklist`, { method: 'POST', body: { user_id, reason } }),
  unblock: (userId: string) =>
    apiRequest<void>(`${P}/blocklist/${enc(userId)}`, { method: 'DELETE' }),
}

/** Saves a file the API made, under the name it gave it. */
export function saveFile({ blob, filename }: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** "2026-11-01" → "November 2026". */
export function monthName(iso: string): string {
  const [y, m] = iso.split('-').map(Number)
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)).toLocaleDateString('en-NG', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/** The last month that has ended, in Lagos time, as YYYY-MM: the one a new run pays. */
export function lastMonth(now = new Date()): string {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000) // Africa/Lagos is UTC+1 all year
  const y = lagos.getUTCFullYear()
  const m = lagos.getUTCMonth() // 0-based: this month; the previous one is m - 1
  return m === 0 ? `${y - 1}-12` : `${y}-${String(m).padStart(2, '0')}`
}

export const LINE_STATUS: Record<PayoutLineStatus, string> = {
  pay: 'Paying',
  below_minimum: 'Below the minimum: carried over',
  no_account: 'No bank account: carried over',
  account_on_hold: 'Account change on hold: carried over',
  nothing_due: 'Nothing due',
}

export const TRANSFER_STATUS: Record<PayoutTransferStatus, string> = {
  queued: 'Queued',
  pending: 'Sent, waiting for the bank',
  otp: 'Waiting for Paystack approval',
  success: 'Paid',
  failed: 'Failed',
  reversed: 'Reversed by the bank',
  unknown: 'Checking with Paystack',
}

export const FLAG_REASON: Record<WatchFlagReason, string> = {
  blocked_account: 'Account on the payout blocklist',
  automation: 'Automated browser',
  account_hours: 'Too many hours in a day',
  repeat_views: 'Repeated views of one title',
  shared_network: 'Many accounts on one network',
  manual: 'Flagged by an admin',
}

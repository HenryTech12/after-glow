'use client'

import { useRef, useState } from 'react'

import { billingApi, checkoutKey } from '@/lib/api/billing'
import { ApiError } from '@/lib/api/client'
import type { CheckoutIn } from '@/lib/api/types'

/**
 * Starts a checkout and hands the browser to Paystack's page (in the preview, the app's own
 * "no money moves" page). One idempotency key per attempt: a double tap or a retry after a
 * network failure reuses it, so the API makes one payment, not two.
 */
export const BACK_KEY = 'afterglow-billing-back'

/** `back` is where the return page offers to go once the payment is through. */
export function useCheckout(back = '/home') {
  const key = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const start = async (body: CheckoutIn) => {
    if (busy) return
    setBusy(true)
    setError(null)
    key.current ??= checkoutKey()
    try {
      const c = await billingApi.checkout(body, key.current)
      try {
        sessionStorage.setItem(BACK_KEY, back)
      } catch {
        // Private mode: the return page falls back to Home.
      }
      window.location.assign(c.authorization_url)
    } catch (err) {
      setBusy(false)
      // A refusal is final for this attempt; a network failure may retry with the same key.
      if (err instanceof ApiError && err.status < 500) key.current = null
      setError(err instanceof ApiError ? err.message : 'We could not start the payment. Try again.')
    }
  }
  return { start, busy, error }
}

'use client'

import { useEffect, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { notifyApi } from '@/lib/api/notify'
import type { EmailStatus } from '@/lib/api/types'

const REASON: Record<string, string> = {
  hard_bounce: 'your mail provider said this address does not exist',
  invalid: 'this address is not valid',
  soft_bounce: 'mail kept bouncing back',
  blocked: 'your mail provider blocked our emails',
  spam: 'one of our emails was marked as spam',
}

/**
 * Shown only when we have stopped emailing the account's address (D-142): it says why, and
 * offers to start again where that is safe. Account emails (sign-in, reset) also stop then.
 */
export default function EmailStatusBanner() {
  const [status, setStatus] = useState<EmailStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const ac = new AbortController()
    notifyApi
      .emailStatus(ac.signal)
      .then(setStatus)
      .catch(() => undefined)
    return () => ac.abort()
  }, [])

  if (!status || status.state === 'delivering') return null

  const resume = async () => {
    setBusy(true)
    setError(null)
    try {
      setStatus(await notifyApi.resumeEmail())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="status"
      data-testid="email-status"
      className="border-gold/40 bg-surface/60 flex flex-col gap-2 rounded-2xl border p-4"
    >
      <p className="font-medium">We’ve stopped emailing {status.address}</p>
      <p className="text-text-2 text-sm">
        Because {REASON[status.reason ?? ''] ?? 'mail to it could not be delivered'}, nothing is
        sent there, account emails included. In-app and push notices still reach you.
      </p>
      {status.can_resume ? (
        <button
          type="button"
          onClick={() => void resume()}
          disabled={busy}
          className="border-border min-h-11 self-start rounded-full border px-4 text-sm font-semibold disabled:opacity-60"
        >
          Start sending email again
        </button>
      ) : (
        <p className="text-text-2 text-sm">
          Mail to this address can’t be delivered, so it stays off. If the address works again,
          contact Afterglow support from Help to have it checked.
        </p>
      )}
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
    </div>
  )
}

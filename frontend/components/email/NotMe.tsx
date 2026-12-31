'use client'

import Link from 'next/link'
import { useState } from 'react'

import { AuthPanel, FormMessage, primaryButton } from '@/components/auth/forms'
import { ApiError } from '@/lib/api/client'
import { notifyApi } from '@/lib/api/notify'

// "This wasn't me", from the new-device sign-in email (D-144). It acts only on a press, never on
// opening the page: mail scanners open links. Then every session on the account ends, the
// remembered devices are forgotten, and a password reset goes to the account's address.

export function NotMe({ token }: { token: string | null }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ reset_sent: boolean } | null>(null)

  if (!token) {
    return (
      <AuthPanel title="This wasn’t me">
        <FormMessage>Open the link in the sign-in email we sent you.</FormMessage>
      </AuthPanel>
    )
  }

  if (result) {
    return (
      <AuthPanel title="You’re signed out everywhere">
        <FormMessage tone="ok">
          Every device signed in to your account has been signed out, this one included.
        </FormMessage>
        <p className="text-text-2 mt-4 text-sm">
          {result.reset_sent
            ? 'We’ve emailed you a link to choose a new password. Use it before you sign in again.'
            : 'Your account signs in with Google: check your Google account’s security page, then sign in again.'}
        </p>
        <Link href="/login" className={`${primaryButton} mt-6`}>
          Sign in
        </Link>
      </AuthPanel>
    )
  }

  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await notifyApi.notMe(token))
    } catch (e) {
      setError(
        e instanceof ApiError && e.status < 500
          ? e.message
          : 'We could not reach Afterglow. Check your connection and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthPanel
      title="This wasn’t me"
      description="Someone signed in to your Afterglow account on a device you didn’t recognise."
    >
      <p className="text-text-2 text-sm">
        We’ll sign your account out on every device, and email you a link to choose a new password.
      </p>
      {error && <FormMessage>{error}</FormMessage>}
      <button
        type="button"
        onClick={() => void go()}
        disabled={busy}
        className={`${primaryButton} mt-6`}
      >
        {busy ? 'Signing out…' : 'Sign me out everywhere'}
      </button>
    </AuthPanel>
  )
}

'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { AuthPanel, FormMessage, primaryButton, secondaryButton } from '@/components/auth/forms'
import { PreviewInbox } from '@/components/auth/PreviewInbox'
import { api } from '@/lib/api/client'
import type { SessionInfo } from '@/lib/api/types'
import { nextStep } from '@/lib/auth/redirect'
import { adoptSession, setSession, useSession } from '@/lib/session'

// One request per token, even when React runs the effect twice (development) or the page
// re-renders: a verification token works once.
const attempts = new Map<string, Promise<SessionInfo>>()

function CheckInbox({ next }: { next: string }) {
  const { status, info, retry } = useSession()
  const [sent, setSent] = useState(0)
  const [error, setError] = useState<string | null>(null)
  if (status === 'loading') {
    return <AuthPanel title="Check your inbox">{null}</AuthPanel>
  }
  if (status === 'error') {
    return (
      <AuthPanel title="Check your inbox">
        <FormMessage>We could not reach Afterglow.</FormMessage>
        <button type="button" onClick={retry} className={`${secondaryButton} mt-4`}>
          Retry
        </button>
      </AuthPanel>
    )
  }
  const user = info.user
  if (!user) {
    return (
      <AuthPanel title="Verify your email" description="Sign in to verify your email address.">
        <Link href="/login" className={primaryButton}>
          Sign in
        </Link>
      </AuthPanel>
    )
  }
  if (user.email_verified) {
    return (
      <AuthPanel title="Email verified" description={`${user.email} is confirmed.`}>
        <Link href={nextStep(info, next)} className={primaryButton}>
          Continue
        </Link>
      </AuthPanel>
    )
  }
  const resend = async () => {
    setError(null)
    try {
      await api.resendVerification()
      setSent((n) => n + 1)
    } catch {
      setError('We could not send it. Try again in a moment.')
    }
  }
  return (
    <AuthPanel
      title="Check your inbox"
      description={
        <>
          We sent a link to <strong className="text-text">{user.email}</strong>. Open it to verify
          your address. You can carry on now: party invites and email notifications start once it is
          verified.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {sent > 0 && <FormMessage tone="ok">A new link is on its way.</FormMessage>}
        {error && <FormMessage>{error}</FormMessage>}
        <Link href={nextStep(info, next)} className={primaryButton}>
          Continue
        </Link>
        <button type="button" onClick={() => void resend()} className={secondaryButton}>
          Send the link again
        </button>
      </div>
      <PreviewInbox email={user.email} refresh={sent} />
    </AuthPanel>
  )
}

function ConfirmToken({ token, next }: { token: string; next: string }) {
  const [result, setResult] = useState<
    { ok: true; info: SessionInfo } | { ok: false; message: string } | null
  >(null)
  useEffect(() => {
    let live = true
    let attempt = attempts.get(token)
    if (!attempt) {
      attempt = api.verifyEmail(token)
      attempts.set(token, attempt)
    }
    attempt
      .then(async (info) => {
        // A sign-up link signs the new account in: this device's guest list and progress
        // merge into its profile here (spec 8.2). An address check changes nothing else.
        if (info.user && info.profile) await adoptSession(info)
        else setSession(info)
        if (live) setResult({ ok: true, info })
      })
      .catch((err: unknown) => {
        attempts.delete(token)
        if (live)
          setResult({
            ok: false,
            message:
              err instanceof Error ? err.message : 'This link has expired or was already used.',
          })
      })
    return () => {
      live = false
    }
  }, [token])

  if (!result) {
    return (
      <AuthPanel title="Verifying your email">
        <p role="status" className="text-text-2">
          One moment…
        </p>
      </AuthPanel>
    )
  }
  if (!result.ok) {
    return (
      <AuthPanel title="That link didn’t work" description={result.message}>
        <div className="flex flex-col gap-3">
          <Link href="/signup" className={primaryButton}>
            Sign up again
          </Link>
          <Link href="/login" className={secondaryButton}>
            Sign in
          </Link>
        </div>
      </AuthPanel>
    )
  }
  return (
    <AuthPanel title="Email verified" description="Thanks. Your address is confirmed.">
      <Link
        href={result.info.user ? nextStep(result.info, next) : '/login'}
        className={primaryButton}
      >
        {result.info.user ? 'Continue' : 'Sign in'}
      </Link>
    </AuthPanel>
  )
}

export function VerifyEmail({ token, next }: { token: string | null; next: string }) {
  return token ? <ConfirmToken token={token} next={next} /> : <CheckInbox next={next} />
}

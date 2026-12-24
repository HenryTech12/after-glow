'use client'

import Link from 'next/link'
import { useEffect, useState, useSyncExternalStore } from 'react'

import { AuthPanel, FormMessage, primaryButton, secondaryButton } from '@/components/auth/forms'
import { PreviewInbox } from '@/components/auth/PreviewInbox'
import { api } from '@/lib/api/client'

// After "Delete account": the account waits 7 days, then is erased (D-066). The emailed link
// (?token=) keeps it; right after deleting (?scheduled=) this page says when it goes.

/** The address just scheduled for deletion, for the mock's preview inbox (sessionStorage). */
export const DELETED_EMAIL_KEY = 'afterglow:deleted-email'

const attempts = new Map<string, Promise<void>>()

function longDate(iso: string): string | null {
  const when = new Date(iso)
  return Number.isNaN(when.getTime())
    ? null
    : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
}

const noSubscribe = () => () => undefined

function Scheduled({ when }: { when: string | null }) {
  const email = useSyncExternalStore(
    noSubscribe,
    () => sessionStorage.getItem(DELETED_EMAIL_KEY) ?? '',
    () => '',
  )
  return (
    <AuthPanel
      title="Your account will be deleted"
      description={
        <>
          {when ? (
            <>
              Everything in it is deleted on <strong className="text-text">{when}</strong>.
            </>
          ) : (
            'Everything in it is deleted in 7 days.'
          )}{' '}
          Changed your mind? Open the link in the email we sent you before then.
        </>
      }
    >
      <Link href="/home" className={secondaryButton}>
        Keep browsing as a guest
      </Link>
      <PreviewInbox email={email} />
    </AuthPanel>
  )
}

function Restore({ token }: { token: string }) {
  const [state, setState] = useState<'working' | 'done' | string>('working')
  useEffect(() => {
    let live = true
    let attempt = attempts.get(token)
    if (!attempt) {
      attempt = api.restoreAccount(token)
      attempts.set(token, attempt)
    }
    attempt
      .then(() => {
        sessionStorage.removeItem(DELETED_EMAIL_KEY)
        if (live) setState('done')
      })
      .catch((err: unknown) => {
        attempts.delete(token)
        if (live)
          setState(
            err instanceof Error ? err.message : 'This link has expired or was already used.',
          )
      })
    return () => {
      live = false
    }
  }, [token])
  if (state === 'working') {
    return (
      <AuthPanel title="Keeping your account">
        <p role="status" className="text-text-2">
          One moment…
        </p>
      </AuthPanel>
    )
  }
  if (state === 'done') {
    return (
      <AuthPanel title="Your account is safe" description="It won’t be deleted. Welcome back.">
        <Link href="/login" className={primaryButton}>
          Sign in
        </Link>
      </AuthPanel>
    )
  }
  return (
    <AuthPanel title="That link didn’t work">
      <FormMessage>{state}</FormMessage>
      <Link href="/login" className={`${secondaryButton} mt-4`}>
        Sign in
      </Link>
    </AuthPanel>
  )
}

export function RestoreAccount({
  token,
  scheduled,
}: {
  token: string | null
  scheduled: string | null
}) {
  if (token) return <Restore token={token} />
  return <Scheduled when={scheduled ? longDate(scheduled) : null} />
}

'use client'

import { useEffect, useId, useState } from 'react'

import { AuthPanel, FormMessage, primaryButton, secondaryButton } from '@/components/auth/forms'
import { ApiError } from '@/lib/api/client'
import { protectionApi } from '@/lib/api/protection'
import type { AppealView } from '@/lib/api/types'

// The page behind the link in a restriction email (D-128). A suspended holder can't sign in, so
// the link's token is the only credential: the page shows what was done and why, and takes one
// appeal. A person decides it and emails the outcome.

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

function what(a: AppealView): string {
  if (a.suspended && a.premieres) return 'Your account was suspended and barred from premieres'
  if (a.suspended) return 'Your account was suspended'
  return 'Your account was barred from premieres'
}

export function AppealForm({ token }: { token: string | null }) {
  const [appeal, setAppeal] = useState<AppealView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const fieldId = useId()
  const hintId = useId()

  useEffect(() => {
    if (!token) return
    let live = true
    protectionApi.appeal(token).then(
      (a) => live && setAppeal(a),
      (e: unknown) =>
        live &&
        setError(
          e instanceof ApiError && e.status < 500
            ? e.message
            : 'We could not reach Afterglow. Check your connection and try again.',
        ),
    )
    return () => {
      live = false
    }
  }, [token, attempt])

  if (!token) {
    return (
      <AuthPanel title="Appeal a decision">
        <FormMessage>Open the link in the email we sent you. It carries your appeal.</FormMessage>
      </AuthPanel>
    )
  }
  if (error) {
    return (
      <AuthPanel title="Appeal a decision">
        <FormMessage>{error}</FormMessage>
        <button
          type="button"
          onClick={() => {
            setError(null)
            setAttempt((n) => n + 1)
          }}
          className={`${secondaryButton} mt-4`}
        >
          Try again
        </button>
      </AuthPanel>
    )
  }
  if (!appeal) {
    return (
      <AuthPanel title="Appeal a decision">
        <p role="status" className="text-text-2">
          Loading…
        </p>
      </AuthPanel>
    )
  }

  const facts = (
    <dl className="bg-surface-2 grid gap-3 rounded-2xl p-4 text-sm">
      <div>
        <dt className="text-muted">What we did, on {date(appeal.restricted_at)}</dt>
        <dd>{what(appeal)}.</dd>
      </div>
      <div>
        <dt className="text-muted">Our reason</dt>
        <dd className="whitespace-pre-line">{appeal.reason}</dd>
      </div>
    </dl>
  )

  if (appeal.status !== 'invited') {
    const decided = appeal.status === 'upheld' || appeal.status === 'overturned'
    return (
      <AuthPanel title={decided ? 'Your appeal was decided' : 'We have your appeal'}>
        {facts}
        <p role="status" className="text-text-2 mt-4 text-pretty">
          {decided && appeal.decided_at
            ? `A person decided it on ${date(appeal.decided_at)} and emailed you the outcome.`
            : `You sent it${appeal.submitted_at ? ` on ${date(appeal.submitted_at)}` : ''}. A person will review it and email you the decision.`}
        </p>
      </AuthPanel>
    )
  }

  const send = async () => {
    setBusy(true)
    setSendError(null)
    try {
      setAppeal(await protectionApi.sendAppeal(token, message.trim()))
    } catch (e) {
      setSendError(
        e instanceof ApiError && e.status < 500 ? e.message : 'We could not send it. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  const length = message.trim().length
  return (
    <AuthPanel
      title="Appeal a decision"
      description="Tell us what happened. A person reads every appeal and emails you the decision."
    >
      {facts}
      <form
        className="mt-5 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <label htmlFor={fieldId} className="text-sm font-medium">
          Your appeal
        </label>
        <textarea
          id={fieldId}
          aria-describedby={hintId}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={2000}
          rows={6}
          className="bg-surface-2 border-border focus-visible:outline-accent rounded-xl border px-4 py-3"
        />
        <p id={hintId} className="text-muted text-xs">
          At least 20 characters ({length}/2,000). Don’t include passwords or card details. You can
          send one appeal; it closes {date(appeal.expires_at)}.
        </p>
        {sendError && <FormMessage>{sendError}</FormMessage>}
        <button type="submit" disabled={busy || length < 20} className={primaryButton}>
          {busy ? 'Sending…' : 'Send my appeal'}
        </button>
      </form>
    </AuthPanel>
  )
}

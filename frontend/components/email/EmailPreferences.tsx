'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { AuthPanel, FormMessage, primaryButton, secondaryButton } from '@/components/auth/forms'
import { ApiError } from '@/lib/api/client'
import { notifyApi } from '@/lib/api/notify'
import {
  NOTIFICATION_CATEGORIES,
  type EmailPrefs,
  type NotificationCategory,
} from '@/lib/api/types'
import { CATEGORY_LABELS } from '@/lib/notify/categories'

// The preference centre behind every non-account email's footer (D-143). The link's token is
// the only credential, so it works signed out; it can change which emails arrive and nothing
// else. With ?unsubscribe=1 (the footer's "Unsubscribe" link) it asks once, then turns off what
// that email's link covers. Mail apps' one-click button posts to the API directly instead.

const ACCOUNT_NOTE =
  'Emails about your account (sign-in, password resets, a new device) still come: they keep it safe.'

function scopeLabel(scope: string): string {
  if (scope === 'all' || scope === 'digest') return 'all Afterglow emails except account emails'
  const known = CATEGORY_LABELS[scope as NotificationCategory]
  return known ? `“${known.label}” emails` : 'these emails'
}

export function EmailPreferences({
  token,
  confirmUnsubscribe,
}: {
  token: string | null
  confirmUnsubscribe: boolean
}) {
  const [prefs, setPrefs] = useState<EmailPrefs | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [asking, setAsking] = useState(confirmUnsubscribe)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!token) return
    let live = true
    notifyApi.emailPrefs(token).then(
      (p) => live && setPrefs(p),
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
  }, [token])

  if (!token || error) {
    return (
      <AuthPanel title="Email preferences">
        <FormMessage>
          {error ?? 'Open the link at the bottom of one of our emails to change what we send.'}
        </FormMessage>
        <p className="text-text-2 mt-4 text-sm">
          Signed in? Choose what arrives in{' '}
          <Link href="/settings#notifications" className="text-text underline underline-offset-4">
            Settings
          </Link>
          .
        </p>
      </AuthPanel>
    )
  }
  if (!prefs) {
    return (
      <AuthPanel title="Email preferences">
        <div aria-busy="true" className="bg-surface-2 h-48 animate-pulse rounded-2xl" />
      </AuthPanel>
    )
  }

  const unsubscribe = async () => {
    setBusy(true)
    setSaveError(null)
    try {
      const r = await notifyApi.unsubscribeAll(token)
      setPrefs((p) =>
        p
          ? {
              ...p,
              email: { ...p.email, ...Object.fromEntries(r.unsubscribed.map((c) => [c, false])) },
            }
          : p,
      )
      setDone(`You’re unsubscribed from ${scopeLabel(r.scope)}.`)
      setAsking(false)
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (cat: string, on: boolean) => {
    const before = prefs
    setPrefs({ ...prefs, email: { ...prefs.email, [cat]: on } })
    setSaved(false)
    setSaveError(null)
    try {
      setPrefs(await notifyApi.saveEmailPrefs(token, { [cat]: on }))
      setSaved(true)
    } catch (e) {
      setPrefs(before)
      setSaveError(e instanceof ApiError ? e.message : 'We could not save that. Try again.')
    }
  }

  if (asking) {
    return (
      <AuthPanel
        title="Unsubscribe?"
        description={`We’ll stop sending ${scopeLabel(prefs.scope)} to ${prefs.address}.`}
      >
        <p className="text-text-2 text-sm">{ACCOUNT_NOTE}</p>
        {saveError && <FormMessage>{saveError}</FormMessage>}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            onClick={() => void unsubscribe()}
            disabled={busy}
            className={primaryButton}
          >
            {busy ? 'Unsubscribing…' : 'Unsubscribe'}
          </button>
          <button type="button" onClick={() => setAsking(false)} className={secondaryButton}>
            Choose what to keep instead
          </button>
        </div>
      </AuthPanel>
    )
  }

  return (
    <AuthPanel title="Email preferences" description={`For ${prefs.address}.`}>
      {done && <FormMessage tone="ok">{done}</FormMessage>}
      <fieldset className="mt-2 flex flex-col gap-1">
        <legend className="text-text-2 mb-2 text-sm">Email me about:</legend>
        {NOTIFICATION_CATEGORIES.filter((c) => c in prefs.email).map((cat) => (
          <label
            key={cat}
            className="bg-surface/60 flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-3"
          >
            <input
              type="checkbox"
              checked={prefs.email[cat] ?? false}
              onChange={(e) => void toggle(cat, e.target.checked)}
              className="accent-accent mt-0.5 size-5"
            />
            <span>
              <span className="font-medium">{CATEGORY_LABELS[cat].label}</span>
              <span className="text-text-2 block text-sm">{CATEGORY_LABELS[cat].description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-text-2 mt-4 text-sm">
        Most of these come together in one daily email, not one by one. {ACCOUNT_NOTE}
      </p>
      <div aria-live="polite" className="mt-3 text-sm">
        {saveError ? (
          <FormMessage>{saveError}</FormMessage>
        ) : saved ? (
          <p className="text-text-2">Saved.</p>
        ) : null}
      </div>
      {!Object.values(prefs.email).every((v) => !v) && (
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="text-text-2 hover:text-text mt-4 min-h-11 text-sm font-semibold underline-offset-4 hover:underline"
        >
          Unsubscribe from {scopeLabel(prefs.scope)}
        </button>
      )}
    </AuthPanel>
  )
}

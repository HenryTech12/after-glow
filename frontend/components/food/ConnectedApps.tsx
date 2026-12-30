'use client'

import { useEffect, useState } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { Section } from '@/components/settings/controls'
import { ApiError } from '@/lib/api/client'
import { foodApi } from '@/lib/api/food'
import type { FoodLinkStatus } from '@/lib/api/types'

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

const OUTCOMES: Record<string, { kind: 'ok' | 'error'; text: string }> = {
  linked: { kind: 'ok', text: 'Chowdeck is linked. You can order food from the player now.' },
  denied: { kind: 'error', text: 'You didn’t allow the link on Chowdeck, so nothing changed.' },
  error: { kind: 'error', text: 'Linking didn’t finish. Try again.' },
}

/** Settings → Connected apps (P5, D-130): link or unlink a Chowdeck account. */
export function ConnectedApps() {
  const [status, setStatus] = useState<FoodLinkStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  // Chowdeck sends the person back with ?chowdeck=linked|denied|error.
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(() => {
    if (typeof window === 'undefined') return null
    const outcome = new URLSearchParams(window.location.search).get('chowdeck')
    return (outcome && OUTCOMES[outcome]) || null
  })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    foodApi.link().then(
      (s) => live && setStatus(s),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [attempt])

  if (status && !status.enabled) return null

  const link = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const { authorize_url } = await foodApi.startLink('/settings#connected-apps')
      window.location.assign(authorize_url)
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : OUTCOMES.error!.text,
      })
      setBusy(false)
    }
  }

  const unlink = async () => {
    setBusy(true)
    setNotice(null)
    try {
      await foodApi.unlink()
      setStatus((s) => (s ? { ...s, linked: false, linked_at: null, scopes: [] } : s))
      setNotice({
        kind: 'ok',
        text: 'Chowdeck is unlinked. We deleted its access from your account.',
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Unlinking didn’t work. Try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      id="connected-apps"
      title="Connected apps"
      description="Apps you let us use on your behalf. You sign in on their own pages; we never see those passwords."
    >
      {notice && (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={notice.kind === 'error' ? 'text-accent-text' : 'text-text-2'}
        >
          {notice.text}
        </p>
      )}
      {failed ? (
        <div role="alert" className="bg-surface flex items-center justify-between rounded-2xl p-4">
          <p>We couldn’t check your connected apps.</p>
          <button
            type="button"
            onClick={() => {
              setFailed(false)
              setAttempt((n) => n + 1)
            }}
            className="text-accent-text min-h-11 font-semibold"
          >
            Retry
          </button>
        </div>
      ) : !status ? (
        <div aria-busy="true" className="bg-surface-2 h-24 animate-pulse rounded-2xl" />
      ) : (
        <div className="bg-surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center">
          <div className="mr-auto">
            <p className="font-semibold">Chowdeck</p>
            <p className="text-text-2 text-sm">
              {status.linked && status.linked_at
                ? `Linked on ${date(status.linked_at)}. Order food from the player and title pages; each order needs your tap.`
                : 'Order food from restaurants near you while you watch.'}
            </p>
          </div>
          {status.linked ? (
            <button
              type="button"
              onClick={() => void unlink()}
              disabled={busy}
              className={`${secondaryButton} sm:w-auto`}
            >
              Unlink
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void link()}
              disabled={busy}
              className={`${primaryButton} sm:w-auto`}
            >
              Link Chowdeck
            </button>
          )}
        </div>
      )}
    </Section>
  )
}

'use client'

import { useState } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { apiRequest } from '@/lib/api/client'

/** Stands in for Chowdeck's own sign-in and consent page in the preview: no password asked. */
export function PreviewConsent() {
  const [busy, setBusy] = useState(false)
  const decide = async (decision: 'allow' | 'deny') => {
    setBusy(true)
    const state = new URLSearchParams(window.location.search).get('state') ?? ''
    const { location } = await apiRequest<{ location: string }>('/food/_preview/consent', {
      method: 'POST',
      body: { state, decision },
    })
    window.location.assign(location)
  }
  return (
    <main className="page-gutter mx-auto flex max-w-md flex-col gap-5 pt-24 pb-16">
      <p className="text-text-2 text-xs tracking-widest uppercase">Preview stand-in</p>
      <h1 className="font-display text-3xl font-extrabold">Link Afterglow to Chowdeck?</h1>
      <p className="text-text-2">
        On the real service this is Chowdeck’s own page, where you sign in to Chowdeck. Afterglow
        never sees that password. Allowing lets Afterglow see your saved addresses, browse menus,
        fill your cart and place orders you confirm, and follow their delivery.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void decide('allow')}
        className={primaryButton}
      >
        Allow
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => void decide('deny')}
        className={secondaryButton}
      >
        Deny
      </button>
    </main>
  )
}

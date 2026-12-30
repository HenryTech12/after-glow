'use client'

import { useState } from 'react'

import { saveFile } from '@/lib/api/payouts'

import { btn, errorText, Notice } from './kit'

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

/** Downloads a statement or export, with its own busy and error state. */
export function DownloadButton({
  label,
  fetch,
}: {
  label: string
  fetch: () => Promise<{ blob: Blob; filename: string }>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        className={btn}
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setError('')
          fetch()
            .then(saveFile)
            .catch((err: unknown) => setError(errorText(err, 'Could not download it. Try again.')))
            .finally(() => setBusy(false))
        }}
      >
        {busy ? 'Preparing…' : label}
      </button>
      {error && <Notice kind="error">{error}</Notice>}
    </span>
  )
}

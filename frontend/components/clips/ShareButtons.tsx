'use client'

import { useState } from 'react'

/** Share a deep link: the system share sheet (Reels, TikTok, anything installed), WhatsApp, copy. */
export function ShareButtons({ path, text }: { path: string; text: string }) {
  const [note, setNote] = useState('')
  const url = () => `${window.location.origin}${path}`
  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ text, url: url() })
        return
      }
      await navigator.clipboard.writeText(url())
      setNote('Link copied')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      setNote('Could not share, copy the link instead')
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url())
      setNote('Link copied')
    } catch {
      setNote('Could not copy the link')
    }
  }
  const btn =
    'border-border inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium hover:bg-white/10'
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void share()}
        className={`${btn} bg-accent border-accent`}
      >
        Share
      </button>
      <button
        type="button"
        onClick={() =>
          window.open(
            `https://wa.me/?text=${encodeURIComponent(`${text} ${url()}`)}`,
            '_blank',
            'noopener',
          )
        }
        className={btn}
      >
        WhatsApp
      </button>
      <button type="button" onClick={() => void copy()} className={btn}>
        Copy link
      </button>
      <p role="status" className="text-muted text-sm">
        {note}
      </p>
    </div>
  )
}

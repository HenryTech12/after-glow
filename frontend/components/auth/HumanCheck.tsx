'use client'

import { useEffect, useId, useRef, useState } from 'react'

import { FormMessage } from '@/components/auth/forms'

// The human check after repeated failed sign-ins (D-066): Cloudflare Turnstile. Its script loads
// only when a check is needed, so no page pays for it up front. Without a site key (local
// previews), a plainly labelled stand-in takes its place; the API's development mode accepts it,
// and staging and production refuse to run without the real check.
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ''
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileApi {
  render(
    el: HTMLElement,
    options: {
      sitekey: string
      theme: 'dark'
      action: string
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
    },
  ): string
  remove(id: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let loading: Promise<TurnstileApi> | null = null

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT
    script.async = true
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error()))
    script.onerror = () => {
      loading = null
      script.remove()
      reject(new Error('Turnstile did not load'))
    }
    document.head.appendChild(script)
  })
  return loading
}

/** Calls `onToken` with a single-use answer once the check passes (null when it lapses). Mount
 * a fresh one (a new `key`) for each try: an answer works once. */
export function HumanCheck({ onToken }: { onToken: (token: string | null) => void }) {
  return SITE_KEY ? <Turnstile onToken={onToken} /> : <PreviewCheck onToken={onToken} />
}

function Turnstile({ onToken }: { onToken: (token: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    let widget: string | undefined
    loadTurnstile()
      .then((turnstile) => {
        if (!live || !box.current) return
        widget = turnstile.render(box.current, {
          sitekey: SITE_KEY,
          theme: 'dark',
          action: 'login',
          callback: (token) => onToken(token),
          'expired-callback': () => onToken(null),
          'error-callback': () => onToken(null),
        })
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
      if (widget) window.turnstile?.remove(widget)
    }
  }, [onToken])
  return (
    <div className="flex flex-col gap-2">
      <div ref={box} className="min-h-[65px]" />
      {failed && (
        <FormMessage>The check could not load. Check your connection, then reload.</FormMessage>
      )}
    </div>
  )
}

function PreviewCheck({ onToken }: { onToken: (token: string | null) => void }) {
  const id = useId()
  return (
    <div className="border-gold/40 bg-gold/5 rounded-2xl border border-dashed p-4">
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
        <input
          id={id}
          type="checkbox"
          className="accent-accent size-5"
          onChange={(e) => onToken(e.target.checked ? 'preview-check' : null)}
        />
        I’m not a robot
      </label>
      <p className="text-text-2 mt-1 text-sm">
        Preview: the Cloudflare Turnstile check appears here once its key is set.
      </p>
    </div>
  )
}

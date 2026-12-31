'use client'

import { useCallback, useEffect, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { notifyApi } from '@/lib/api/notify'
import type { PushSubscriptionInfo } from '@/lib/api/types'
import { usePreferences } from '@/lib/store/preferences'

type Support = 'ok' | 'unsupported' | 'ios-install' | 'denied'

/** iPhone and iPad allow web push only from a site added to the Home Screen (iOS 16.4+). */
function isIos(): boolean {
  const ua = navigator.userAgent
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
}

function isInstalled(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

function support(): Support {
  if (isIos() && !isInstalled()) return 'ios-install'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return 'ok'
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

function b64url(buf: ArrayBuffer | null): string {
  if (!buf) return ''
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/')
  if (existing) return existing
  // The app registers its worker a few seconds after load (D-049); asked sooner, do it now.
  await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  return navigator.serviceWorker.ready
}

/**
 * Web push for this browser (D-145). Nothing is asked of the browser until the person presses
 * the button: the permission prompt follows a click, never a page load. Which kinds of
 * notification arrive by push is chosen in the table above; quiet hours hold them; Data Saver
 * stops them unless the person says otherwise here.
 */
export default function PushSettings() {
  const [state, setState] = useState<Support | null>(null)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [items, setItems] = useState<PushSubscriptionInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saver = usePreferences((s) => s.dataMode === 'saver')

  const refresh = useCallback(async (ep: string | null) => {
    const r = await notifyApi.pushSubscriptions(ep ?? undefined)
    setItems(r.items)
  }, [])

  useEffect(() => {
    let live = true
    const s = support()
    void (async () => {
      try {
        const config = await notifyApi.pushConfig()
        if (!live) return
        setState(s)
        setEnabled(config.enabled)
        setPublicKey(config.public_key)
        let ep: string | null = null
        if (s === 'ok') {
          const reg = await navigator.serviceWorker.getRegistration('/')
          const sub = reg ? await reg.pushManager.getSubscription() : null
          ep = sub?.endpoint ?? null
        }
        if (!live) return
        setEndpoint(ep)
        await refresh(ep)
      } catch {
        if (!live) return
        setState(s)
        setEnabled(false)
      }
    })()
    return () => {
      live = false
    }
  }, [refresh])

  const mine = items.find((i) => i.this_browser) ?? null

  const send = async (sub: PushSubscription, dataSaverOk: boolean) => {
    const json = sub.toJSON()
    const r = await notifyApi.subscribe({
      endpoint: sub.endpoint,
      keys: {
        p256dh: json.keys?.p256dh ?? b64url(sub.getKey('p256dh')),
        auth: json.keys?.auth ?? b64url(sub.getKey('auth')),
      },
      data_saver_ok: dataSaverOk,
    })
    setEndpoint(sub.endpoint)
    setItems(r.items)
  }

  const turnOn = async () => {
    if (!publicKey) return
    setBusy(true)
    setError(null)
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'ok')
        if (permission !== 'denied')
          setError('Push stays off: the browser was not allowed to show them.')
        return
      }
      const reg = await registration()
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }))
      await send(sub, false)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We could not turn on push here. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const turnOff = async () => {
    setBusy(true)
    setError(null)
    try {
      const reg = await navigator.serviceWorker.getRegistration('/')
      const sub = reg ? await reg.pushManager.getSubscription() : null
      const ep = sub?.endpoint ?? endpoint
      if (sub) await sub.unsubscribe()
      if (ep) setItems((await notifyApi.unsubscribe(ep)).items)
      setEndpoint(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We could not turn off push. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const setDataSaverOk = async (on: boolean) => {
    setBusy(true)
    setError(null)
    try {
      const reg = await navigator.serviceWorker.getRegistration('/')
      const sub = reg ? await reg.pushManager.getSubscription() : null
      if (sub) await send(sub, on)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We could not save that. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setError(null)
    try {
      setItems((await notifyApi.removeSubscription(id)).items)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We could not remove that browser.')
    }
  }

  if (state === null || enabled === null) {
    return <div aria-busy="true" className="bg-surface-2 h-20 animate-pulse rounded-2xl" />
  }

  const others = items.filter((i) => !i.this_browser)

  return (
    <div className="bg-surface/60 flex flex-col gap-3 rounded-2xl p-4" data-testid="push-settings">
      <div>
        <h3 className="font-medium">Push on this device</h3>
        <p className="text-text-2 text-sm">
          Push is free and comes from Afterglow itself. Choose which kinds above; quiet hours hold
          them.
        </p>
      </div>

      {!enabled ? (
        <p className="text-text-2 text-sm">
          Push isn’t available yet. You’ll still get notices in the app.
        </p>
      ) : state === 'ios-install' ? (
        <p className="text-text-2 text-sm" data-testid="ios-push-hint">
          On iPhone and iPad, push works only once Afterglow is on your Home Screen: tap{' '}
          <span className="text-text font-medium">Share</span>, then{' '}
          <span className="text-text font-medium">Add to Home Screen</span>, then open Afterglow
          from there and turn push on in Settings.
        </p>
      ) : state === 'unsupported' ? (
        <p className="text-text-2 text-sm">
          This browser doesn’t support push. You’ll still get notices in the app.
        </p>
      ) : state === 'denied' ? (
        <p className="text-text-2 text-sm">
          Notifications are blocked for Afterglow in this browser’s settings. Allow them there, then
          come back here.
        </p>
      ) : mine ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            <span className="text-text font-medium">Push is on</span>{' '}
            <span className="text-text-2">for {mine.label}.</span>
          </p>
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={mine.data_saver_ok}
              disabled={busy}
              onChange={(e) => void setDataSaverOk(e.target.checked)}
              className="accent-accent mt-0.5 size-5"
            />
            <span>
              <span className="font-medium">Also when Data Saver is on</span>
              <span className="text-text-2 block">
                {saver
                  ? 'Data Saver is on, so push is paused unless you tick this.'
                  : 'With Data Saver on, push pauses unless you tick this.'}
              </span>
            </span>
          </label>
          <button
            type="button"
            onClick={() => void turnOff()}
            disabled={busy}
            className="border-border min-h-11 self-start rounded-full border px-4 text-sm font-semibold disabled:opacity-60"
          >
            Turn off push here
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void turnOn()}
          disabled={busy}
          className="bg-accent hover:bg-accent-hover min-h-11 self-start rounded-full px-4 text-sm font-semibold text-white disabled:opacity-60"
        >
          {busy ? 'Turning on…' : 'Turn on push in this browser'}
        </button>
      )}

      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}

      {others.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-text-2 text-sm font-medium">Other browsers with push</h4>
          <ul className="flex flex-col gap-1">
            {others.map((s) => (
              <li key={s.id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span>{s.label}</span>
                <button
                  type="button"
                  onClick={() => void remove(s.id)}
                  className="text-text-2 hover:text-text min-h-11 font-semibold"
                  aria-label={`Stop push to ${s.label}`}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

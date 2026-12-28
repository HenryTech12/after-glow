import { describe, expect, it, vi } from 'vitest'

import {
  envelopeEndpoint,
  installReporter,
  reporterScript,
  sendServerError,
} from '@/lib/errors/reporter'

const DSN = 'https://pubkey@o9.ingest.de.sentry.io/42'

function fakeWindow() {
  const listeners: Record<string, ((e: unknown) => void)[]> = {}
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(new Response()),
  )
  const w = {
    crypto: globalThis.crypto,
    location: { href: 'https://app.example/watch/okada?t=secret#x' },
    fetch,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      ;(listeners[type] ??= []).push(fn)
    },
  }
  const fire = (type: string, e: unknown) => listeners[type]?.forEach((fn) => fn(e))
  return { w: w as unknown as Window, fetch, fire }
}

describe('error reporter', () => {
  it('builds the envelope endpoint from a DSN and refuses bad ones', () => {
    expect(envelopeEndpoint(DSN)).toBe(
      'https://o9.ingest.de.sentry.io/api/42/envelope/?sentry_key=pubkey&sentry_version=7',
    )
    expect(envelopeEndpoint('http://k@x.io/1')).toBeNull()
    expect(envelopeEndpoint('https://x.io/1')).toBeNull()
    expect(envelopeEndpoint(undefined)).toBeNull()
  })

  it('is absent from the page without a DSN', () => {
    expect(reporterScript({})).toBeNull()
    const script = reporterScript({ NEXT_PUBLIC_SENTRY_DSN: DSN, DEPLOY_ENV: 'staging' })
    expect(script).toContain('"environment":"staging"')
  })

  it('sends uncaught errors once each, at most five, without query strings', () => {
    const { w, fetch, fire } = fakeWindow()
    installReporter(
      { endpoint: envelopeEndpoint(DSN)!, dsn: DSN, environment: 'production', release: 'r1' },
      w,
    )
    const err = new TypeError('x is undefined')
    err.stack = 'TypeError: x is undefined\n    at play (https://app.example/_next/a.js?v=1:10:20)'
    fire('error', { error: err, message: err.message })
    fire('error', { error: err, message: err.message })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toContain('/api/42/envelope/')
    const [head, item, event] = String(init.body)
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(head.dsn).toBe(DSN)
    expect(item).toEqual({ type: 'event' })
    expect(event.request.url).toBe('https://app.example/watch/okada')
    expect(event.release).toBe('r1')
    expect(event.exception.values[0]).toMatchObject({ type: 'TypeError', value: 'x is undefined' })
    expect(event.exception.values[0].stacktrace.frames[0]).toMatchObject({
      function: 'play',
      filename: 'https://app.example/_next/a.js',
      lineno: 10,
      colno: 20,
    })
    for (let i = 0; i < 10; i++) fire('unhandledrejection', { reason: `failure ${i}` })
    expect(fetch).toHaveBeenCalledTimes(5)
    // A failed image load (no error, no message) is not an error report.
    fire('error', {})
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('runs as source text, the way the layout sends it', () => {
    const { w, fetch, fire } = fakeWindow()
    // The page gets installReporter's source text; rebuilt from that text, it must still work
    // (nothing outside the function body). Here it runs on a fake window.
    const fn = new Function(`return ${installReporter.toString()}`)() as typeof installReporter
    fn({ endpoint: envelopeEndpoint(DSN)!, dsn: DSN, environment: 'x', release: '' }, w)
    fire('unhandledrejection', { reason: new Error('late') })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('sends server errors with the digest and no stack in the message', async () => {
    const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response()),
    )
    const err = Object.assign(new Error('db down'), { digest: 'D123' })
    await sendServerError(
      err,
      '/title/x?ref=mail',
      { NEXT_PUBLIC_SENTRY_DSN: DSN },
      send as unknown as typeof fetch,
    )
    const event = JSON.parse(String(send.mock.calls[0]![1].body).split('\n')[2]!)
    expect(event.transaction).toBe('/title/x')
    expect(event.tags).toEqual({ runtime: 'server', digest: 'D123' })
    await sendServerError(err, '/', {}, send as unknown as typeof fetch)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

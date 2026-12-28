import { describe, expect, it } from 'vitest'

import { contentSecurityPolicy, makeNonce, originOf, sentryOrigin } from '@/lib/csp'

const PROD = {
  apiMode: 'live',
  apiUrl: 'https://api.example.com',
  mediaUrl: 'https://media.example.com/',
  uploadOrigin: 'https://acct.r2.cloudflarestorage.com',
  livekitOrigin: 'wss://party.livekit.cloud',
  sentryDsn: 'https://key@o1.ingest.de.sentry.io/2',
  https: true,
}

function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split('; ').map((d) => {
      const [name = '', ...values] = d.split(' ')
      return [name, values]
    }),
  )
}

describe('content security policy', () => {
  it('locks scripts to the nonce and forbids frames, plugins and framing', () => {
    const d = directives(contentSecurityPolicy('abc123', '/home', PROD))
    expect(d['script-src']).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"])
    expect(d['frame-src']).toEqual(["'none'"])
    expect(d['object-src']).toEqual(["'none'"])
    expect(d['frame-ancestors']).toEqual(["'none'"])
    expect(d['base-uri']).toEqual(["'self'"])
    expect(d['form-action']).toEqual(["'self'"])
    expect(d['upgrade-insecure-requests']).toEqual([])
  })

  it('lets the browser reach exactly the API, media, uploads, LiveKit and Sentry', () => {
    const d = directives(contentSecurityPolicy('n', '/watch/x', PROD))
    expect(d['connect-src']).toEqual([
      "'self'",
      'blob:',
      'https://api.example.com',
      'wss://api.example.com',
      'https://media.example.com',
      'https://acct.r2.cloudflarestorage.com',
      'wss://party.livekit.cloud',
      'https://party.livekit.cloud',
      'https://o1.ingest.de.sentry.io',
    ])
    expect(d['media-src']).toEqual(["'self'", 'blob:', 'https://media.example.com'])
    expect(d['img-src']).toContain('https://media.example.com')
  })

  it('allows the Turnstile frame and script on the sign-in page only', () => {
    const login = directives(contentSecurityPolicy('n', '/login', PROD))
    expect(login['frame-src']).toEqual(['https://challenges.cloudflare.com'])
    expect(login['script-src']).toContain('https://challenges.cloudflare.com')
    const signup = directives(contentSecurityPolicy('n', '/signup', PROD))
    expect(signup['frame-src']).toEqual(["'none'"])
  })

  it('a mock build talks to no API; development allows eval and the HMR socket', () => {
    const mock = directives(contentSecurityPolicy('n', '/home', { apiMode: 'mock' }))
    expect(mock['connect-src']).toEqual(["'self'", 'blob:'])
    expect(mock['upgrade-insecure-requests']).toBeUndefined()
    const mixed = directives(
      contentSecurityPolicy('n', '/home', { apiMode: 'mock', liveAreas: 'auth' }),
    )
    expect(mixed['connect-src']).toEqual([
      "'self'",
      'blob:',
      'http://localhost:8000',
      'ws://localhost:8000',
    ])
    const dev = directives(contentSecurityPolicy('n', '/home', { dev: true }))
    expect(dev['script-src']).toContain("'unsafe-eval'")
    expect(dev['connect-src']).toContain('ws:')
    expect(directives(contentSecurityPolicy('n', '/home', PROD))['script-src']).not.toContain(
      "'unsafe-eval'",
    )
  })

  it('adds a report endpoint when one is configured', () => {
    const policy = contentSecurityPolicy('n', '/', { ...PROD, reportUri: 'https://r.example/csp' })
    expect(policy.endsWith('report-uri https://r.example/csp')).toBe(true)
  })

  it('ignores malformed origins and makes fresh nonces', () => {
    expect(originOf('not a url')).toBeNull()
    expect(originOf(undefined)).toBeNull()
    expect(sentryOrigin('http://key@insecure.example/1')).toBeNull()
    const nonces = new Set(Array.from({ length: 50 }, makeNonce))
    expect(nonces.size).toBe(50)
    for (const n of nonces) expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/)
  })
})

// The Content Security Policy for every page (D-094), built per request by proxy.ts.
//
// - Scripts run only with this response's nonce ('strict-dynamic' lets those scripts load the
//   app's own chunks and, on the sign-in page, Cloudflare Turnstile). No inline script without
//   the nonce, no eval, no plugins, no <base> rewrites, nobody may frame the app.
// - frame-src 'none': the app embeds no third-party frames (D-088: no YouTube or other embeds).
//   The one exception is the Turnstile human check on /login, which renders inside Cloudflare's
//   frame; it is allowed on that page only.
// - connect-src lists the exact origins the browser talks to: the API (HTTPS and WebSocket),
//   the media edge, the storage endpoint that takes direct uploads, LiveKit for party calls
//   and Sentry for error reports, plus blob: for offline downloads. Nothing else.
// - style-src keeps 'unsafe-inline': React renders style attributes (motion, layout sizes) and
//   CSP nonces cannot cover attributes. Styles cannot run code; scripts stay locked down.

export interface CspEnv {
  /** NEXT_PUBLIC_API_MODE: in a mock build the browser talks to no API... */
  apiMode?: string
  /** ...unless some areas are live (NEXT_PUBLIC_API_LIVE_AREAS). */
  liveAreas?: string
  apiUrl?: string
  mediaUrl?: string
  /** UPLOAD_ORIGIN: the S3/R2 endpoint origin that presigned upload URLs point at. */
  uploadOrigin?: string
  /** LIVEKIT_ORIGIN: wss://project.livekit.cloud (HTTPS is derived for its region lookup). */
  livekitOrigin?: string
  sentryDsn?: string
  /** CSP_REPORT_URI: where browsers send violation reports (Sentry's security endpoint). */
  reportUri?: string
  /** Development server: React needs eval for its debug stacks, and HMR uses a WebSocket. */
  dev?: boolean
  /** Deployed over HTTPS: upgrade any stray http:// request. */
  https?: boolean
}

const TURNSTILE = 'https://challenges.cloudflare.com'
/** Pages that show the Turnstile human check (components/auth/HumanCheck.tsx). */
const TURNSTILE_PAGES = new Set(['/login'])

/** The origin of a URL, or null when it is missing or not a URL. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return u.origin === 'null' ? null : u.origin
  } catch {
    return null
  }
}

/** ws(s):// for an http(s):// origin and the other way round. */
function pair(origin: string): string {
  if (origin.startsWith('https://')) return `wss://${origin.slice(8)}`
  if (origin.startsWith('http://')) return `ws://${origin.slice(7)}`
  if (origin.startsWith('wss://')) return `https://${origin.slice(6)}`
  if (origin.startsWith('ws://')) return `http://${origin.slice(5)}`
  return origin
}

/** Sentry's ingest origin from a DSN such as https://key@o1.ingest.de.sentry.io/2. */
export function sentryOrigin(dsn: string | undefined): string | null {
  const origin = originOf(dsn)
  return origin && origin.startsWith('https://') ? origin : null
}

function unique(values: (string | null | undefined | false)[]): string[] {
  return [...new Set(values.filter((v): v is string => Boolean(v)))]
}

export function contentSecurityPolicy(nonce: string, pathname: string, env: CspEnv): string {
  const live = env.apiMode === 'live' || Boolean(env.liveAreas)
  const api = live ? originOf(env.apiUrl ?? 'http://localhost:8000') : null
  const media = originOf(env.mediaUrl)
  const upload = originOf(env.uploadOrigin)
  const livekit = originOf(env.livekitOrigin)
  const sentry = sentryOrigin(env.sentryDsn)
  const turnstile = TURNSTILE_PAGES.has(pathname)

  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    [
      'script-src',
      unique([
        "'self'",
        `'nonce-${nonce}'`,
        "'strict-dynamic'",
        env.dev && "'unsafe-eval'",
        turnstile && TURNSTILE,
      ]),
    ],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', unique(["'self'", 'data:', 'blob:', media])],
    ['font-src', ["'self'"]],
    ['media-src', unique(["'self'", 'blob:', media])],
    [
      'connect-src',
      unique([
        "'self'",
        // Offline downloads: hls.js reads decrypted segments from blob: URLs.
        'blob:',
        api,
        api && pair(api),
        media,
        upload,
        livekit,
        livekit && pair(livekit),
        sentry,
        turnstile && TURNSTILE,
        env.dev && 'ws:',
      ]),
    ],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['frame-src', turnstile ? [TURNSTILE] : ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ]
  if (env.https) directives.push(['upgrade-insecure-requests', []])
  if (env.reportUri) directives.push(['report-uri', [env.reportUri]])
  return directives.map(([name, values]) => [name, ...values].join(' ')).join('; ')
}

/** A fresh, unguessable nonce for one response (128 random bits, base64). */
export function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

// Error tracking for the web app (D-095), without the Sentry SDK: the SDK would add 25 KB+ to
// every route's first load, past the bundle caps. Instead:
// - in the browser, `installReporter` runs as an inline script (root layout, with the CSP
//   nonce) only when NEXT_PUBLIC_SENTRY_DSN is set. It sends uncaught errors and unhandled
//   promise rejections straight to Sentry's envelope endpoint, at most 5 per page, once each.
// - on the server, instrumentation.ts sends render errors with `sendServerError`.
// No personal data: no cookies, no user, no query strings (they can hold tokens or emails).

export interface ReporterConfig {
  /** https://o1.ingest.sentry.io/api/2/envelope/?sentry_key=…&sentry_version=7 */
  endpoint: string
  dsn: string
  environment: string
  release: string
}

/** Sentry's envelope URL for a DSN such as https://key@o1.ingest.sentry.io/2, or null. */
export function envelopeEndpoint(dsn: string | undefined): string | null {
  if (!dsn) return null
  try {
    const u = new URL(dsn)
    const project = u.pathname.replace(/^\/+|\/+$/g, '')
    if (u.protocol !== 'https:' || !u.username || !/^\d+$/.test(project)) return null
    return `${u.origin}/api/${project}/envelope/?sentry_key=${u.username}&sentry_version=7`
  } catch {
    return null
  }
}

/**
 * Installed in the page as `(installReporter)(config)`: it must stay self-contained (no imports,
 * no outer variables), because it is sent as source text.
 */
export function installReporter(config: ReporterConfig, w: Window = window): void {
  const seen: Record<string, 1> = {}
  let sent = 0
  const clean = (url: string) => String(url || '').split(/[?#]/)[0]
  const frames = (stack: string) =>
    String(stack || '')
      .split('\n')
      .map((line) => {
        const m = /(?:at\s+(?:(.*?)\s+\()?|^(.*?)@)(\S+?):(\d+):(\d+)\)?\s*$/.exec(line.trim())
        return m
          ? {
              function: m[1] || m[2] || '?',
              filename: clean(m[3] ?? ''),
              lineno: Number(m[4]),
              colno: Number(m[5]),
              in_app: true,
            }
          : null
      })
      .filter(Boolean)
      .reverse()
  const report = (type: string, value: string, stack: string) => {
    const key = type + ':' + value
    if (sent >= 5 || seen[key]) return
    seen[key] = 1
    sent++
    const id = Array.from(w.crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const now = new Date().toISOString()
    const event = {
      event_id: id,
      timestamp: now,
      platform: 'javascript',
      level: 'error',
      environment: config.environment,
      release: config.release || undefined,
      request: { url: clean(w.location.href) },
      tags: { runtime: 'browser' },
      exception: {
        values: [{ type, value: value.slice(0, 500), stacktrace: { frames: frames(stack) } }],
      },
    }
    const body =
      JSON.stringify({ event_id: id, sent_at: now, dsn: config.dsn }) +
      '\n' +
      JSON.stringify({ type: 'event' }) +
      '\n' +
      JSON.stringify(event)
    // text/plain: a simple request, no CORS preflight. keepalive: survives the page closing.
    w.fetch(config.endpoint, {
      method: 'POST',
      body,
      keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    }).catch(() => {})
  }
  w.addEventListener('error', (e: ErrorEvent) => {
    // Resource load failures (an image) have no error object: the app already shows fallbacks.
    if (!e.error && !e.message) return
    const err = e.error as Error | undefined
    report(err?.name || 'Error', err?.message || e.message, err?.stack || '')
  })
  w.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    const r = e.reason as Error | string | undefined
    if (r && typeof r === 'object') report(r.name || 'UnhandledRejection', r.message, r.stack || '')
    else report('UnhandledRejection', String(r), '')
  })
}

/** The inline script for the root layout, or null when error tracking is off. */
export function reporterScript(env: Record<string, string | undefined>): string | null {
  const dsn = env.NEXT_PUBLIC_SENTRY_DSN
  const endpoint = envelopeEndpoint(dsn)
  if (!dsn || !endpoint) return null
  const config: ReporterConfig = {
    endpoint,
    dsn,
    environment: env.DEPLOY_ENV || env.VERCEL_ENV || 'development',
    release: env.NEXT_PUBLIC_RELEASE || env.VERCEL_GIT_COMMIT_SHA || '',
  }
  return `(function(){try{(${installReporter.toString()})(${JSON.stringify(config)})}catch(_){}})()`
}

/** Sends one server-side render error to Sentry (instrumentation.ts). */
export async function sendServerError(
  error: unknown,
  path: string,
  env: Record<string, string | undefined>,
  send: typeof fetch = fetch,
): Promise<void> {
  const dsn = env.NEXT_PUBLIC_SENTRY_DSN
  const endpoint = envelopeEndpoint(dsn)
  if (!dsn || !endpoint) return
  const err = error instanceof Error ? error : new Error(String(error))
  const id = crypto.randomUUID().replace(/-/g, '')
  const now = new Date().toISOString()
  const event = {
    event_id: id,
    timestamp: now,
    platform: 'node',
    level: 'error',
    environment: env.DEPLOY_ENV || env.VERCEL_ENV || 'development',
    release: env.NEXT_PUBLIC_RELEASE || env.VERCEL_GIT_COMMIT_SHA || undefined,
    transaction: path.split(/[?#]/)[0],
    tags: { runtime: 'server', digest: (err as Error & { digest?: string }).digest },
    exception: { values: [{ type: err.name, value: err.message.slice(0, 500) }] },
    extra: { stack: err.stack?.slice(0, 4000) },
  }
  const body = [{ event_id: id, sent_at: now, dsn }, { type: 'event' }, event]
    .map((part) => JSON.stringify(part))
    .join('\n')
  await send(endpoint, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-sentry-envelope' },
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

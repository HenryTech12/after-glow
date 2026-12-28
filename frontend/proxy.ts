// Every page gets a fresh CSP nonce (D-094). Next.js reads the nonce from the request's
// Content-Security-Policy header and puts it on its own scripts; components/ui/InlineScript
// puts it on ours. Static files, images and link prefetches are skipped.
import { NextResponse, type NextRequest } from 'next/server'

import { contentSecurityPolicy, makeNonce } from '@/lib/csp'

const ENV = {
  apiMode: process.env.NEXT_PUBLIC_API_MODE,
  liveAreas: process.env.NEXT_PUBLIC_API_LIVE_AREAS,
  apiUrl: process.env.NEXT_PUBLIC_API_URL,
  mediaUrl: process.env.NEXT_PUBLIC_MEDIA_URL,
  uploadOrigin: process.env.UPLOAD_ORIGIN,
  livekitOrigin: process.env.LIVEKIT_ORIGIN,
  sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  reportUri: process.env.CSP_REPORT_URI,
  dev: process.env.NODE_ENV === 'development',
  https: process.env.DEPLOY_ENV === 'production' || process.env.DEPLOY_ENV === 'staging',
}

export function proxy(request: NextRequest) {
  const nonce = makeNonce()
  const policy = contentSecurityPolicy(nonce, request.nextUrl.pathname, ENV)
  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', policy)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', policy)
  return response
}

export const config = {
  matcher: [
    {
      source:
        '/((?!_next/static|_next/image|api/|art/|icons/|journeys/|media/|vendor/|sw\\.js|icon\\.svg|favicon\\.ico|manifest\\.webmanifest).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
}

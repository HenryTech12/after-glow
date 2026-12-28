import type { NextConfig } from 'next'

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
  // Deployed builds only (D-094): HTTPS everywhere for two years. No preload: joining the
  // browser preload list is a separate, hard-to-undo step for the owner to take later.
  ...(['staging', 'production'].includes(process.env.DEPLOY_ENV ?? '')
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }]
    : []),
]

// A live build (staging, production) never carries the mock API: its modules resolve to a stub
// that throws, and scripts/check-no-mock.mjs scans the output after the build (D-093).
const LIVE_BUILD = process.env.NEXT_PUBLIC_API_MODE === 'live'
const NO_MOCK = './lib/api/no-mock.ts'

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Docker image runs the self-contained server; local `next start` keeps the default.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  poweredByHeader: false,
  // Inlined into the bundle even when unset, so a mock build or a fully live build drops the
  // code for the modes it cannot be in (the mixed-mode area routing, the mock transport hooks).
  env: {
    NEXT_PUBLIC_API_MODE: process.env.NEXT_PUBLIC_API_MODE === 'live' ? 'live' : 'mock',
    NEXT_PUBLIC_API_LIVE_AREAS: process.env.NEXT_PUBLIC_API_LIVE_AREAS ?? '',
  },
  turbopack: LIVE_BUILD
    ? {
        resolveAlias: {
          '@/mocks/transport': NO_MOCK,
          '@/mocks/identity': NO_MOCK,
          '@/mocks/realtime': NO_MOCK,
        },
      }
    : undefined,
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      {
        // hls.js's worker, named by its version (D-077): a new version is a new file.
        source: '/vendor/:file',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        // The service worker must never be served stale, or users get stuck on an old shell.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ]
  },
}

export default nextConfig

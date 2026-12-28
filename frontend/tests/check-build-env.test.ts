import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// @ts-expect-error: a plain .mjs build script, typed loosely here
import { problems, WEB_RULES } from '../scripts/check-build-env.mjs'

type Rule = { name: string; rule: string; value?: string }
const manifest = JSON.parse(readFileSync('../deploy/env-manifest.json', 'utf8')) as {
  variables: { name: string; store: string; rule: string }[]
}

const COMPLETE = {
  DEPLOY_ENV: 'production',
  NEXT_PUBLIC_API_MODE: 'live',
  NEXT_PUBLIC_API_URL: 'https://api.afterglow.film',
  NEXT_PUBLIC_MEDIA_URL: 'https://media.afterglow.film',
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAAAAA-site-key',
  NEXT_PUBLIC_SENTRY_DSN: 'https://key@o1.ingest.de.sentry.io/3',
  RENDER_KEY: 'r'.repeat(40),
  UPLOAD_ORIGIN: 'https://0123abcd.r2.cloudflarestorage.com',
  LIVEKIT_ORIGIN: 'wss://afterglow-abc.livekit.cloud',
}

describe('web build guard (D-093)', () => {
  it('has the same rules as the manifest’s Vercel entries', () => {
    const fromManifest = manifest.variables
      .filter((v) => v.store === 'vercel' && v.name !== 'DEPLOY_ENV')
      .map((v) => `${v.name} ${v.rule}`)
      .sort()
    const fromScript = (WEB_RULES as Rule[])
      .map((r) => `${r.name} ${r.rule}${r.value ? `:${r.value}` : ''}`)
      .sort()
    expect(fromScript).toEqual(fromManifest)
  })

  it('passes a complete deployed build', () => {
    expect(problems(COMPLETE)).toEqual([])
  })

  it('names each missing or wrong setting', () => {
    const out = problems({
      ...COMPLETE,
      NEXT_PUBLIC_API_MODE: 'mock',
      RENDER_KEY: 'short',
      UPLOAD_ORIGIN: '',
    })
    expect(out).toEqual([
      'NEXT_PUBLIC_API_MODE must be "live"',
      'RENDER_KEY must be 32+ random characters',
      'UPLOAD_ORIGIN must be an https:// URL',
    ])
    expect(problems({ ...COMPLETE, NEXT_PUBLIC_API_LIVE_AREAS: 'auth' })).toEqual([
      'NEXT_PUBLIC_API_LIVE_AREAS must be empty (no mixed mock/live build)',
    ])
    expect(problems({ ...COMPLETE, DEPLOY_ENV: 'prod' })).toEqual([
      'DEPLOY_ENV must be staging or production, not "prod"',
    ])
  })

  it('leaves local, CI and the mock preview project alone', () => {
    expect(problems({})).toEqual([])
    expect(problems({ VERCEL_ENV: 'production' })).toEqual([])
    expect(problems({ VERCEL_ENV: 'preview', NEXT_PUBLIC_API_MODE: 'live' })).toEqual([])
  })

  it('a live build on Vercel production must say which deployment it is', () => {
    expect(problems({ VERCEL_ENV: 'production', NEXT_PUBLIC_API_MODE: 'live' })).toEqual([
      'DEPLOY_ENV must be set (staging or production) for a live Vercel production deployment',
    ])
  })
})

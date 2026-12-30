// Before `next build`: a staging or production web build must be a fully live build with every
// setting it needs (D-093). Set DEPLOY_ENV=staging or DEPLOY_ENV=production in the hosting
// platform's environment (Vercel: per environment). Without DEPLOY_ENV this is a local,
// preview or CI build and nothing is enforced, except that a live build in Vercel's production
// environment must say which deployment it is. (The mock preview project of D-033 builds main
// as Vercel "production" too, and stays a mock build: nothing to enforce there.) The rules
// mirror the Vercel entries of deploy/env-manifest.json (tests/check-build-env.test.ts keeps
// the two in step).

export const WEB_RULES = [
  { name: 'NEXT_PUBLIC_API_MODE', rule: 'equals', value: 'live' },
  { name: 'NEXT_PUBLIC_API_LIVE_AREAS', rule: 'empty' },
  { name: 'NEXT_PUBLIC_API_URL', rule: 'https' },
  { name: 'NEXT_PUBLIC_MEDIA_URL', rule: 'https' },
  { name: 'NEXT_PUBLIC_TURNSTILE_SITE_KEY', rule: 'set' },
  { name: 'NEXT_PUBLIC_SENTRY_DSN', rule: 'https' },
  { name: 'NEXT_PUBLIC_FOOD_ENABLED', rule: 'optional-bool' },
  { name: 'RENDER_KEY', rule: 'secret' },
  { name: 'UPLOAD_ORIGIN', rule: 'https' },
  { name: 'LIVEKIT_ORIGIN', rule: 'wss' },
]

export function problems(env) {
  const deploy = env.DEPLOY_ENV
  if (!deploy) {
    return env.VERCEL_ENV === 'production' && env.NEXT_PUBLIC_API_MODE === 'live'
      ? ['DEPLOY_ENV must be set (staging or production) for a live Vercel production deployment']
      : []
  }
  if (deploy !== 'staging' && deploy !== 'production') {
    return [`DEPLOY_ENV must be staging or production, not "${deploy}"`]
  }
  const out = []
  for (const { name, rule, value } of WEB_RULES) {
    const v = env[name] ?? ''
    const fail = {
      equals: v !== value && `must be "${value}"`,
      empty: v !== '' && 'must be empty (no mixed mock/live build)',
      set: v === '' && 'must be set',
      https: !/^https:\/\/[^\s/]+/.test(v) && 'must be an https:// URL',
      wss: !/^wss:\/\/[^\s/]+/.test(v) && 'must be a wss:// URL',
      secret: v.length < 32 && 'must be 32+ random characters',
      'optional-bool': !['', 'true', 'false'].includes(v) && 'must be true, false or unset',
    }[rule]
    if (fail) out.push(`${name} ${fail}`)
  }
  return out
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const found = problems(process.env)
  if (found.length) {
    console.error(`✗ This ${process.env.DEPLOY_ENV ?? 'production'} build is missing settings:`)
    for (const p of found) console.error(`  - ${p}`)
    process.exit(1)
  }
  if (process.env.DEPLOY_ENV)
    process.stdout.write(`✓ ${process.env.DEPLOY_ENV} build settings complete` + '\n')
}

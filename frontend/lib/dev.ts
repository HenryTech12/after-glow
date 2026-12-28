/**
 * The component gallery is a development tool. It is served:
 * - when not running a production build (`next dev`), or
 * - when ENABLE_DEV_GALLERY=1 is set at runtime: end-to-end tests against the production
 *   build, and preview deployments, which set it for the Preview environment only.
 * A production deployment never serves it, even with the flag set by mistake: Vercel's
 * VERCEL_ENV=production, or DEPLOY_ENV=production on any other host, turns it off (D-033).
 * Read per request, so no rebuild is needed to switch it.
 */
export function isDevGalleryEnabled(env: Record<string, string | undefined>): boolean {
  if (env.VERCEL_ENV === 'production') return false
  if (env.DEPLOY_ENV === 'production' || env.DEPLOY_ENV === 'staging') return false
  return env.NODE_ENV !== 'production' || env.ENABLE_DEV_GALLERY === '1'
}

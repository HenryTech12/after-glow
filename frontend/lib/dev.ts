/**
 * The component gallery is a development tool. It is served when not running a production
 * build, or when ENABLE_DEV_GALLERY=1 is set at runtime (used by end-to-end tests against
 * the production build). Read per request, so no rebuild is needed to switch it.
 */
export function isDevGalleryEnabled(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV !== 'production' || env.ENABLE_DEV_GALLERY === '1'
}

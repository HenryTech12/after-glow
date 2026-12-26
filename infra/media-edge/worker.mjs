// Cloudflare Worker entry for the media edge (D-075): R2 bound as MEDIA, the token keys as the
// secret MEDIA_TOKEN_KEYS ("kid:secret,..."), the web origins as EDGE_ORIGINS. Deploy with
// wrangler (see wrangler.toml.example and docs/RUNBOOK.md). Edge-cached copies are keyed by the
// object, not the URL, so viewers holding different tokens share one cached segment; a token is
// still checked on every request before anything is served.
import { handle, parseKeys } from './edge.mjs'

const CACHE_MAX_BYTES = 64 * 1024 * 1024
const cacheKey = (key) => new Request(`https://media-cache.internal/${key}`)

function r2Store(env, ctx) {
  return {
    async head(key) {
      const object = await env.MEDIA.head(key)
      return object ? { size: object.size, etag: object.httpEtag } : null
    },
    async get(key, range) {
      if (!range) {
        const hit = await caches.default.match(cacheKey(key))
        if (hit) return { body: hit.body }
      }
      const object = await env.MEDIA.get(key, range ? { range } : undefined)
      if (!object) return null
      if (range || object.size > CACHE_MAX_BYTES) return { body: object.body }
      const [served, kept] = object.body.tee()
      // Segments never change; playlists may (AV1 joins the master later): a minute.
      const maxAge = key.endsWith('.m3u8') ? 60 : 31536000
      ctx.waitUntil(
        caches.default.put(
          cacheKey(key),
          new Response(kept, { headers: { 'Cache-Control': `public, max-age=${maxAge}` } }),
        ),
      )
      return { body: served }
    },
  }
}

let keys = null
export default {
  async fetch(request, env, ctx) {
    keys ??= parseKeys(env.MEDIA_TOKEN_KEYS)
    return handle(request, {
      keys,
      origins: String(env.EDGE_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
      store: r2Store(env, ctx),
      nowSec: () => Math.floor(Date.now() / 1000),
    })
  },
}

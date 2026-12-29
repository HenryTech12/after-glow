// The media edge (D-075): serves encoded video from the private media bucket to players that
// hold a playback token, and to nobody else. The same code runs as a Cloudflare Worker in front
// of R2 (worker.mjs) and as a small Node server in front of MinIO locally and in CI (server.mjs).
//
// Episode stills (D-104) and house ad pictures (D-111) are the exceptions: public at
// /a/art/... and /a/ads/..., no token.
//
// A token sits in the URL path: /m/<token>/titles/<title>/<asset>/<file...>. HLS playlists name
// their variants, segments and subtitles by relative URLs, so the player resolves every one of
// them under the same /m/<token>/ prefix: one token covers the hundreds of requests of a film,
// with no call to the API per segment. A token is scoped to one title and asset (its prefix) and
// lasts minutes; the player swaps in a fresh one before it runs out (lib/player/token.ts).
//
// token  = base64url(payload JSON) "." base64url(HMAC-SHA256(key[kid], base64url(payload)))
// payload = {"v":1,"k":kid,"p":"titles/<title>/<asset>","s":<playback session>,"e":<unix exp>,
//            "h":<max height, optional>}
//
// "h" caps the quality this viewer is entitled to (D-110: free 720p, Premium 1080p). With it,
// a rung folder above the cap (h264_1080p/...) is refused, and a master playlist is served with
// the variants above the cap taken out, so a player never even asks for them. A token without
// "h" is uncapped.
//
// Uses only Web APIs (crypto.subtle, Request, Response, TextEncoder), so it runs unchanged in
// Workers and in Node 20+.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const TYPES = {
  m3u8: 'application/vnd.apple.mpegurl',
  m4s: 'video/iso.segment',
  mp4: 'video/mp4',
  jpg: 'image/jpeg',
  vtt: 'text/vtt; charset=utf-8',
}
const PREFIX = /^titles\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/
// art/<title>/<episode>/<16 hex>-<width>.webp: what backend/app/modules/catalogue/stills.py writes.
const ART = /^art\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,96}\/[0-9a-f]{16}-(320|640|1280)\.webp$/
// ads/<ad>/<16 hex>-<width>.webp: house ad pictures (D-111), from backend/app/modules/ads/images.py.
const ADS = /^ads\/ad_[0-9a-f]{16}\/[0-9a-f]{16}-(600|640|1200|1280)\.webp$/
const ART_CACHE = 'public, max-age=31536000, immutable'

const PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/
const MAX_TOKEN = 600
const MAX_DEPTH = 4

/** "kid:secret,kid2:secret2" -> Map; the first is the one the API signs with. */
export function parseKeys(text) {
  const keys = new Map()
  for (const item of String(text || '').split(',')) {
    const at = item.indexOf(':')
    if (at < 1) continue
    const kid = item.slice(0, at).trim()
    const secret = item.slice(at + 1).trim()
    if (/^[a-z0-9]{1,8}$/.test(kid) && secret.length >= 16) keys.set(kid, secret)
  }
  return keys
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

const imported = new Map()
async function hmacKey(secret) {
  let key = imported.get(secret)
  if (!key) {
    key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    imported.set(secret, key)
  }
  return key
}

/**
 * The token's payload when it is genuine and current; otherwise { error } naming why:
 * MEDIA_TOKEN_INVALID (forged, malformed, unknown key) or MEDIA_TOKEN_EXPIRED.
 */
export async function verifyToken(token, keys, nowSec) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN) return { error: 'MEDIA_TOKEN_INVALID' }
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return { error: 'MEDIA_TOKEN_INVALID' }
  const raw = fromBase64Url(body)
  const signature = fromBase64Url(sig)
  if (!raw || !signature || signature.length !== 32) return { error: 'MEDIA_TOKEN_INVALID' }
  let payload
  try {
    payload = JSON.parse(decoder.decode(raw))
  } catch {
    return { error: 'MEDIA_TOKEN_INVALID' }
  }
  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.k !== 'string' ||
    typeof payload.p !== 'string' ||
    typeof payload.s !== 'string' ||
    !Number.isInteger(payload.e) ||
    !PREFIX.test(payload.p) ||
    (payload.h !== undefined && !(Number.isInteger(payload.h) && payload.h >= 144 && payload.h <= 4320))
  )
    return { error: 'MEDIA_TOKEN_INVALID' }
  const secret = keys.get(payload.k)
  if (!secret) return { error: 'MEDIA_TOKEN_INVALID' }
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), signature, encoder.encode(body))
  if (!ok) return { error: 'MEDIA_TOKEN_INVALID' }
  if (payload.e <= nowSec) return { error: 'MEDIA_TOKEN_EXPIRED' }
  return { payload }
}

/** One "bytes=a-b" / "bytes=a-" / "bytes=-n" range against a size; null when absent. */
export function parseRange(header, size) {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return { invalid: true }
  let start
  let end
  if (m[1] === '') {
    const suffix = Number(m[2])
    if (suffix === 0) return { invalid: true }
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start > end || start >= size) return { invalid: true }
  return { offset: start, length: end - start + 1 }
}

function corsHeaders(origin, origins) {
  const headers = {}
  if (origin && (origins.includes(origin) || origins.includes('*'))) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Expose-Headers'] = 'Content-Length, Content-Range, Accept-Ranges'
  }
  headers.Vary = 'Origin'
  return headers
}

function refuse(status, code, cors) {
  return new Response(JSON.stringify({ error: { code } }), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

/**
 * Answers one request. `store.get(key, range)` reads the bucket: null when the object does not
 * exist, else { size, body, contentType?, etag? } with body holding the requested range only.
 * `nowSec` is the clock, injectable for tests.
 */
export async function handle(request, { keys, origins, store, nowSec }) {
  const cors = corsHeaders(request.headers.get('Origin'), origins)
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, HEAD',
        'Access-Control-Allow-Headers': 'Range',
        'Access-Control-Max-Age': '86400',
      },
    })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return refuse(405, 'METHOD_NOT_ALLOWED', cors)
  }
  const url = new URL(request.url)
  const parts = url.pathname.split('/')
  // Episode stills (D-104): public catalogue art under art/, named by their content hash, so
  // they never change. Only that exact shape is served without a token.
  if (parts[1] === 'a') {
    const key = parts.slice(2).join('/')
    if (!ART.test(key) && !ADS.test(key)) return refuse(404, 'NOT_FOUND', cors)
    return serve(request, store, key, 'webp', ART_CACHE, cors)
  }
  // ['', 'm', token, 'titles', title, asset, ...file]
  if (parts[1] !== 'm' || parts.length < 7) return refuse(404, 'NOT_FOUND', cors)
  const verdict = await verifyToken(parts[2], keys, nowSec())
  if (verdict.error) return refuse(403, verdict.error, cors)
  const key = parts.slice(3).join('/')
  const file = parts.slice(6)
  const { p: prefix } = verdict.payload
  // Only files under the token's own title and asset; no "..", no hidden names, known types.
  if (
    !key.startsWith(`${prefix}/`) ||
    file.length > MAX_DEPTH ||
    !file.every((part) => PART.test(part) && !part.includes('..'))
  )
    return refuse(403, 'MEDIA_TOKEN_SCOPE', cors)
  const ext = file.at(-1).split('.').pop()
  if (!(ext in TYPES)) return refuse(404, 'NOT_FOUND', cors)
  const cap = verdict.payload.h
  if (cap !== undefined) {
    const rung = RUNG.exec(file[0])
    if (rung && Number(rung[2]) > cap) return refuse(403, 'MEDIA_QUALITY_LOCKED', cors)
    if (file.length === 1 && MASTER.test(file[0])) return capped(request, store, key, cap, cors)
  }

  // Private: a URL holds a token, so no shared cache may keep it beyond the token's life.
  const left = Math.max(0, verdict.payload.e - nowSec())
  return serve(
    request,
    store,
    key,
    ext,
    `private, max-age=${ext === 'm3u8' ? 0 : Math.min(left, 3600)}`,
    cors,
  )
}

const RUNG = /^(h264|av1)_(\d+)p$/
const MASTER = /^master[A-Za-z0-9_]*\.m3u8$/
const RESOLUTION = /RESOLUTION=\d+x(\d+)/

/** A master playlist without the variants above `cap` (and their I-frame playlists). */
export function capMaster(text, cap) {
  const lines = text.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const height = RESOLUTION.exec(line)
    const over = height && Number(height[1]) > cap
    if (line.startsWith('#EXT-X-STREAM-INF') && over) {
      i++ // and the URI line that follows it
      continue
    }
    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF') && over) continue
    out.push(line)
  }
  return out.join('\n')
}

async function capped(request, store, key, cap, cors) {
  const object = await store.get(key, null)
  if (!object) return refuse(404, 'NOT_FOUND', cors)
  const body = encoder.encode(capMaster(await new Response(object.body).text(), cap))
  const headers = {
    ...cors,
    'Content-Type': TYPES.m3u8,
    'Cache-Control': 'private, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(body.length),
  }
  return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers })
}

async function serve(request, store, key, ext, cacheControl, cors) {
  const rangeHeader = request.headers.get('Range')
  const head = await store.head(key)
  if (!head) return refuse(404, 'NOT_FOUND', cors)
  const range = parseRange(rangeHeader, head.size)
  if (range?.invalid) {
    return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${head.size}` } })
  }
  const object = request.method === 'HEAD' ? { ...head, body: null } : await store.get(key, range)
  if (!object) return refuse(404, 'NOT_FOUND', cors)
  const headers = {
    ...cors,
    'Content-Type': ext === 'webp' ? 'image/webp' : TYPES[ext],
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  }
  if (head.etag) headers.ETag = head.etag
  if (range) {
    headers['Content-Range'] = `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`
    headers['Content-Length'] = String(range.length)
    return new Response(object.body, { status: 206, headers })
  }
  headers['Content-Length'] = String(head.size)
  return new Response(object.body, { status: 200, headers })
}

/** The bucket key a request asks for, without its token: the edge cache's key (worker.mjs). */
export function objectKeyOf(url) {
  const parts = new URL(url).pathname.split('/')
  return parts.slice(parts[1] === 'a' ? 2 : 3).join('/')
}

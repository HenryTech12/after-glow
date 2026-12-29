// node --test infra/media-edge   (D-075)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { capMaster, handle, objectKeyOf, parseKeys, parseRange, verifyToken } from './edge.mjs'
import { s3Store, signedHeaders, startServer } from './server.mjs'

const vector = JSON.parse(readFileSync(new URL('./test-vector.json', import.meta.url)))
const keys = parseKeys(vector.keys)
const before = () => vector.expires_at - 60
const prefix = vector.prefix

function memoryStore(files) {
  return {
    async head(key) {
      return key in files ? { size: files[key].length, etag: '"e1"' } : null
    },
    async get(key, range) {
      if (!(key in files)) return null
      const data = files[key]
      return { body: range ? data.slice(range.offset, range.offset + range.length) : data }
    },
  }
}

const files = {
  [`${prefix}/master.m3u8`]: new TextEncoder().encode('#EXTM3U\nh264_360p/index.m3u8\n'),
  [`${prefix}/h264_360p/seg_00001.m4s`]: new Uint8Array(1000).map((_, i) => i % 256),
  [`${prefix}/h264_1080p/seg_00001.m4s`]: new Uint8Array(10),
  [`${prefix}/master_h264.m3u8`]: new TextEncoder().encode(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nh264_360p/index.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\nh264_720p/index.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nh264_1080p/index.m3u8\n' +
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,RESOLUTION=1920x1080,URI="h264_1080p/iframes.m3u8"\n',
  ),
  [`${prefix}/subtitles/sub_1-v2.vtt`]: new TextEncoder().encode('WEBVTT\n'),
  [`titles/other/asset_x/master.m3u8`]: new TextEncoder().encode('#EXTM3U\n'),
  ['art/ttl_1/ep_1/0123456789abcdef-640.webp']: new Uint8Array(64),
  ['art/ttl_1/ep_1/0123456789abcdef-640.jpg']: new Uint8Array(64),
  ['ads/ad_0123456789abcdef/0123456789abcdef-1280.webp']: new Uint8Array(32),
  ['ads/ad_0123456789abcdef/0123456789abcdef-1280.png']: new Uint8Array(32),
}
const ctx = (overrides = {}) => ({
  keys,
  origins: ['http://localhost:3000'],
  store: memoryStore(files),
  nowSec: before,
  ...overrides,
})
const at = (path, init) => new Request(`http://edge/m/${vector.token}/${path}`, init)

test('a token the API signed verifies here (shared vector)', async () => {
  const { payload, error } = await verifyToken(vector.token, keys, before())
  assert.equal(error, undefined)
  assert.deepEqual(payload, { v: 1, k: 't1', p: prefix, s: vector.session, e: vector.expires_at })
})

test('forged, altered, unknown-key and expired tokens are refused', async () => {
  const [body, sig] = vector.token.split('.')
  const flipped = sig.slice(0, -2) + (sig.at(-2) === 'A' ? 'B' : 'A') + sig.at(-1)
  for (const bad of [
    `${body}.${flipped}`,
    `${body.slice(0, -2)}xx.${sig}`,
    'nonsense',
    `${body}.${sig}.extra`,
    '',
  ])
    assert.equal((await verifyToken(bad, keys, before())).error, 'MEDIA_TOKEN_INVALID', bad)
  assert.equal((await verifyToken(vector.token, parseKeys('t2:another-secret-0123456'), before())).error, 'MEDIA_TOKEN_INVALID')
  assert.equal((await verifyToken(vector.token, keys, vector.expires_at)).error, 'MEDIA_TOKEN_EXPIRED')
  // A rotated-out key still verifies while it is listed.
  const rotated = parseKeys(`new:fresh-secret-0123456789,${vector.keys}`)
  assert.equal((await verifyToken(vector.token, rotated, before())).error, undefined)
})

test('serves files under the token’s own title and asset, with CORS for the app', async () => {
  const response = await handle(at(`${prefix}/master.m3u8`, { headers: { Origin: 'http://localhost:3000' } }), ctx())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/vnd.apple.mpegurl')
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:3000')
  assert.equal(response.headers.get('cache-control'), 'private, max-age=0')
  assert.match(await response.text(), /h264_360p/)
  const segment = await handle(at(`${prefix}/h264_360p/seg_00001.m4s`), ctx())
  assert.equal(segment.status, 200)
  assert.equal(segment.headers.get('cache-control'), 'private, max-age=60')
  assert.equal((await segment.arrayBuffer()).byteLength, 1000)
  assert.equal(segment.headers.get('access-control-allow-origin'), null)
  const vtt = await handle(at(`${prefix}/subtitles/sub_1-v2.vtt`), ctx())
  assert.equal(vtt.headers.get('content-type'), 'text/vtt; charset=utf-8')
})

test('nothing outside the token’s scope, no traversal, no unknown types', async () => {
  for (const path of [
    'titles/other/asset_x/master.m3u8',
    `${prefix}/../../other/asset_x/master.m3u8`,
    `${prefix}/.hidden.m3u8`,
    `${prefix}/a/b/c/d/e.m4s`,
  ]) {
    const response = await handle(at(path), ctx())
    assert.equal(response.status, 403, path)
    assert.equal((await response.json()).error.code, 'MEDIA_TOKEN_SCOPE')
  }
  assert.equal((await handle(at(`${prefix}/source.mov`), ctx())).status, 404)
  assert.equal((await handle(at(`${prefix}/missing.m4s`), ctx())).status, 404)
  assert.equal((await handle(new Request('http://edge/titles/x'), ctx())).status, 404)
  assert.equal((await handle(at(`${prefix}/master.m3u8`, { method: 'POST' }), ctx())).status, 405)
  const expired = await handle(at(`${prefix}/master.m3u8`), ctx({ nowSec: () => vector.expires_at }))
  assert.equal(expired.status, 403)
  assert.equal((await expired.json()).error.code, 'MEDIA_TOKEN_EXPIRED')
})

test('episode stills are public under /a/, in their one exact shape only', async () => {
  const still = await handle(new Request('http://edge/a/art/ttl_1/ep_1/0123456789abcdef-640.webp'), ctx())
  assert.equal(still.status, 200)
  assert.equal(still.headers.get('content-type'), 'image/webp')
  assert.equal(still.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal(still.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await still.arrayBuffer()).byteLength, 64)
  assert.equal(objectKeyOf('http://edge/a/art/ttl_1/ep_1/0123456789abcdef-640.webp'), 'art/ttl_1/ep_1/0123456789abcdef-640.webp')
  for (const path of [
    'art/ttl_1/ep_1/0123456789abcdef-640.jpg',
    'art/ttl_1/ep_1/0123456789abcdef-999.webp',
    'art/ttl_1/ep_1/0123456789ABCDEF-640.webp',
    'art/ttl_1/0123456789abcdef-640.webp',
    'art/ttl_1/ep_1/../ep_2/0123456789abcdef-640.webp',
    `${prefix}/master.m3u8`,
    `${prefix}/h264_360p/seg_00001.m4s`,
    'art/ttl_1/ep_1/fedcba9876543210-640.webp',
  ]) {
    const response = await handle(new Request(`http://edge/a/${path}`), ctx())
    assert.equal(response.status, 404, path)
  }
  // The token path serves no stills either: they are not video.
  assert.equal((await handle(at('art/ttl_1/ep_1/0123456789abcdef-640.webp'), ctx())).status, 403)
})

test('byte ranges, preflight and HEAD', async () => {
  const part = await handle(at(`${prefix}/h264_360p/seg_00001.m4s`, { headers: { Range: 'bytes=10-19' } }), ctx())
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000')
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
  const bad = await handle(at(`${prefix}/h264_360p/seg_00001.m4s`, { headers: { Range: 'bytes=5000-' } }), ctx())
  assert.equal(bad.status, 416)
  assert.deepEqual(parseRange('bytes=-100', 1000), { offset: 900, length: 100 })
  assert.deepEqual(parseRange('bytes=990-2000', 1000), { offset: 990, length: 10 })
  assert.deepEqual(parseRange('bytes=1-2,4-5', 1000), { invalid: true })
  const preflight = await handle(
    at(`${prefix}/master.m3u8`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000' } }),
    ctx(),
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Range')
  const head = await handle(at(`${prefix}/h264_360p/seg_00001.m4s`, { method: 'HEAD' }), ctx())
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), '1000')
  assert.equal(objectKeyOf(`http://edge/m/${vector.token}/${prefix}/master.m3u8`), `${prefix}/master.m3u8`)
})

test('signature V4 headers have the S3 shape (MinIO checks the signature below)', () => {
  const headers = signedHeaders({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    now: new Date('2013-05-24T00:00:00Z'),
  })
  assert.equal(headers['x-amz-date'], '20130524T000000Z')
  assert.match(headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)
})

// Against MinIO when it runs (CI e2e and local development): the whole path, bucket private.
const minio = process.env.EDGE_TEST_S3_ENDPOINT
test('reads a private bucket through the Node server', { skip: !minio && 'EDGE_TEST_S3_ENDPOINT not set' }, async () => {
  const store = s3Store({
    endpoint: minio,
    bucket: process.env.S3_BUCKET_MEDIA || 'afterglow-media',
    accessKey: process.env.S3_ACCESS_KEY || 'afterglow',
    secretKey: process.env.S3_SECRET_KEY || 'afterglow-dev-secret',
    region: process.env.S3_REGION || 'us-east-1',
  })
  const key = `${prefix}/edge-test.vtt`
  const url = `${minio}/${process.env.S3_BUCKET_MEDIA || 'afterglow-media'}/${key}`
  const put = await fetch(url, {
    method: 'PUT',
    body: 'WEBVTT\n\nedge test\n',
    headers: signedHeaders({
      method: 'PUT',
      url,
      accessKey: process.env.S3_ACCESS_KEY || 'afterglow',
      secretKey: process.env.S3_SECRET_KEY || 'afterglow-dev-secret',
      region: 'us-east-1',
    }),
  })
  assert.equal(put.status, 200, await put.text())
  assert.equal((await fetch(url)).status, 403) // private without a signature
  const server = startServer({ port: 0, keys, origins: [], store, host: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  const { port } = server.address()
  try {
    // The vector's token expires in 2030, so it is current now.
    const ok = await fetch(`http://127.0.0.1:${port}/m/${vector.token}/${key}`)
    assert.equal(ok.status, 200)
    assert.equal(await ok.text(), 'WEBVTT\n\nedge test\n')
    const ranged = await fetch(`http://127.0.0.1:${port}/m/${vector.token}/${key}`, { headers: { Range: 'bytes=0-5' } })
    assert.equal(ranged.status, 206)
    assert.equal(await ranged.text(), 'WEBVTT')
    assert.equal((await fetch(`http://127.0.0.1:${port}/m/${vector.token}/${prefix}/missing.vtt`)).status, 404)
  } finally {
    server.close()
  }
})

test('a capped token (D-110) verifies here, locks rungs above it and trims the master', async () => {
  const capped = vector.capped
  const verdict = await verifyToken(capped.token, keys, before())
  assert.equal(verdict.payload.h, capped.max_height)
  const as = (path) => new Request(`http://edge/m/${capped.token}/${path}`)
  const locked = await handle(as(`${prefix}/h264_1080p/seg_00001.m4s`), ctx())
  assert.equal(locked.status, 403)
  assert.equal((await locked.json()).error.code, 'MEDIA_QUALITY_LOCKED')
  assert.equal((await handle(as(`${prefix}/h264_360p/seg_00001.m4s`), ctx())).status, 200)
  const master = await handle(as(`${prefix}/master_h264.m3u8`), ctx())
  assert.equal(master.status, 200)
  const text = await master.text()
  assert.equal(master.headers.get('content-length'), String(new TextEncoder().encode(text).length))
  assert.match(text, /h264_720p\/index\.m3u8/)
  assert.doesNotMatch(text, /1080/)
  // The uncapped token still gets every rung.
  assert.match(await (await handle(at(`${prefix}/master_h264.m3u8`), ctx())).text(), /h264_1080p/)
  assert.equal((await handle(at(`${prefix}/h264_1080p/seg_00001.m4s`), ctx())).status, 200)
})

test('capMaster keeps everything at or under the cap', () => {
  const text = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\na.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nb.m3u8\n'
  assert.equal(capMaster(text, 720), '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\na.m3u8\n')
  assert.equal(capMaster(text, 1080), text)
})

test('house ad pictures are public under /a/ads/, in their one exact shape only', async () => {
  const ok = await handle(new Request('http://edge/a/ads/ad_0123456789abcdef/0123456789abcdef-1280.webp'), ctx())
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'image/webp')
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  for (const path of [
    'ads/ad_0123456789abcdef/0123456789abcdef-1280.png',
    'ads/ad_0123456789abcdef/0123456789abcdef-999.webp',
    'ads/x/0123456789abcdef-1280.webp',
  ]) {
    assert.equal((await handle(new Request(`http://edge/a/${path}`), ctx())).status, 404, path)
  }
})

// The media edge as a Node server in front of S3-compatible storage (D-075): MinIO locally, in
// Docker Compose and in CI. Same rules as the Cloudflare Worker (edge.mjs); objects are read
// with S3 Signature V4 requests, so the bucket stays private. No dependencies.
//
//   EDGE_PORT=9100 MEDIA_TOKEN_KEYS=kid:secret EDGE_ORIGINS=http://localhost:3000 \
//   S3_ENDPOINT_URL=http://localhost:9000 S3_ACCESS_KEY=… S3_SECRET_KEY=… \
//   S3_BUCKET_MEDIA=afterglow-media node server.mjs
import { createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { handle, parseKeys } from './edge.mjs'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()
const encodeKey = (key) =>
  key
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/')

/** Headers for an S3 request signed with Signature V4 (path style, unsigned payload). */
export function signedHeaders({ method, url, accessKey, secretKey, region, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const date = amzDate.slice(0, 8)
  const target = new URL(url)
  const headers = {
    host: target.host,
    'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
    'x-amz-date': amzDate,
  }
  const names = Object.keys(headers).sort()
  const canonical = [
    method,
    target.pathname,
    '',
    ...names.map((n) => `${n}:${headers[n]}`),
    '',
    names.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const scope = `${date}/${region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  let key = hmac(`AWS4${secretKey}`, date)
  for (const part of [region, 's3', 'aws4_request']) key = hmac(key, part)
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  return {
    'x-amz-content-sha256': headers['x-amz-content-sha256'],
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  }
}

export function s3Store({ endpoint, bucket, accessKey, secretKey, region }) {
  const objectUrl = (key) => `${endpoint.replace(/\/$/, '')}/${bucket}/${encodeKey(key)}`
  // Storage has 30 s to start answering. The body then streams at the viewer's pace (a phone on
  // slow data may take longer than that over one segment), so the timer stops at the headers.
  const request = async (method, key, extra = {}) => {
    const url = objectUrl(key)
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error('storage did not answer in 30 s')), 30_000)
    try {
      return await fetch(url, {
        method,
        headers: { ...signedHeaders({ method, url, accessKey, secretKey, region }), ...extra },
        signal: abort.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    async head(key) {
      const response = await request('HEAD', key)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`storage answered ${response.status}`)
      return { size: Number(response.headers.get('content-length')), etag: response.headers.get('etag') }
    },
    async get(key, range) {
      const extra = range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {}
      const response = await request('GET', key, extra)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`storage answered ${response.status}`)
      return { body: response.body }
    },
  }
}

export function startServer({ port, keys, origins, store, host = '0.0.0.0' }) {
  const server = createServer(async (req, res) => {
    try {
      const request = new Request(`http://${req.headers.host ?? 'edge'}${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).flatMap(([k, v]) =>
          Array.isArray(v) ? v.map((x) => [k, x]) : v === undefined ? [] : [[k, v]],
        ),
      })
      const response = await handle(request, {
        keys,
        origins,
        store,
        nowSec: () => Math.floor(Date.now() / 1000),
      })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body && req.method !== 'HEAD') {
        // A viewer who goes away, or storage failing mid-body, ends this response only.
        await pipeline(Readable.fromWeb(response.body), res).catch(() => res.destroy())
      } else {
        await response.body?.cancel()
        res.end()
      }
    } catch (err) {
      console.error('media edge:', err?.message ?? err)
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' })
      res.end('{"error":{"code":"STORAGE_UNAVAILABLE"}}')
    }
  })
  server.listen(port, host)
  return server
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env
  const keys = parseKeys(env.MEDIA_TOKEN_KEYS)
  if (keys.size === 0) {
    console.error('MEDIA_TOKEN_KEYS must hold at least one kid:secret (16+ characters)')
    process.exit(1)
  }
  const port = Number(env.EDGE_PORT || 9100)
  startServer({
    port,
    keys,
    origins: String(env.EDGE_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
    store: s3Store({
      endpoint: env.S3_ENDPOINT_URL || 'http://localhost:9000',
      bucket: env.S3_BUCKET_MEDIA || 'afterglow-media',
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
      region: env.S3_REGION || 'us-east-1',
    }),
  })
  console.log(`media edge on :${port}`)
}

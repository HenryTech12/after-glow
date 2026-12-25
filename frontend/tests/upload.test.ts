import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { api, ApiError, send } from '@/lib/api/client'
import { startUpload, studioApi } from '@/lib/api/studio'
import {
  backoff,
  base64FromHex,
  hex,
  meteredConnection,
  uploadFile,
  wholeSha256,
} from '@/lib/api/upload'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetStudio, setStudioPartSize } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

// The uploader (D-070): parts in parallel, each signed for its SHA-256, retried with backoff,
// waiting out a lost connection, resumable from what storage holds.

const PART = 32 * 1024
const noWait = () => Promise.resolve()

async function asAdmin() {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email: 'admin@example.com', password: 'films4ever', display_name: 'Ada' })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
  await studioApi.previewRole('admin')
  return studioApi.create({ title: 'Uploads', kind: 'movie' })
}

function fileOf(size: number) {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31) % 251
  return new File([bytes], 'film.mp4', { type: 'video/mp4' })
}

async function sessionFor(titleId: string, file: File) {
  return startUpload({
    title_id: titleId,
    filename: file.name,
    size: file.size,
    type: file.type,
    duration_sec: 90,
    width: 1280,
    height: 720,
    rights_basis: 'owner',
    rights_confirmed: true,
  })
}

const mock = (r: Request) => send(r, false)
const isPart = (r: Request) => r.method === 'PUT' && r.url.includes('/mock-storage/')

beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetStudio()
  setStudioPartSize(PART)
})
afterEach(() => setStudioPartSize(null))

describe('checksums', () => {
  it('matches what storage computes: SHA-256 of the part SHA-256s', async () => {
    const a = hex(await crypto.subtle.digest('SHA-256', new Uint8Array([1])))
    const b = hex(await crypto.subtle.digest('SHA-256', new Uint8Array([2])))
    const joined = new Uint8Array(64)
    joined.set(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([1]))), 0)
    joined.set(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([2]))), 32)
    expect(await wholeSha256([a, b])).toBe(hex(await crypto.subtle.digest('SHA-256', joined)))
    expect(base64FromHex('00ff')).toBe('AP8=')
  })

  it('backs off 1 s, 2 s, 4 s… up to 30 s, with jitter', () => {
    for (const [attempt, base] of [
      [1, 1000],
      [2, 2000],
      [3, 4000],
      [9, 30_000],
    ] as const) {
      const ms = backoff(attempt)
      expect(ms).toBeGreaterThanOrEqual(base * 0.75)
      expect(ms).toBeLessThanOrEqual(base * 1.25)
    }
  })
})

describe('uploading', () => {
  it('needs the rights declaration', async () => {
    const t = await asAdmin()
    const f = fileOf(100)
    await expect(
      startUpload({
        title_id: t.id,
        filename: f.name,
        size: f.size,
        type: f.type,
        duration_sec: 90,
        width: 1280,
        height: 720,
        rights_basis: 'owner',
        rights_confirmed: false,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD_RIGHTS' })
  })

  it('sends at most the parallel limit at once, then completes with the whole checksum', async () => {
    const t = await asAdmin()
    const file = fileOf(PART * 7 + 10)
    let inFlight = 0
    let most = 0
    const transport = async (r: Request) => {
      inFlight += 1
      most = Math.max(most, inFlight)
      await new Promise((res) => setTimeout(res, 5))
      try {
        return await mock(r)
      } finally {
        inFlight -= 1
      }
    }
    const progress: number[] = []
    const job = await uploadFile(file, await sessionFor(t.id, file), {
      parallel: 3,
      transport,
      onProgress: (n) => progress.push(n),
    })
    expect(most).toBe(3)
    expect(progress.at(-1)).toBe(file.size)
    expect(job.stage).toBe('probe')
    expect(job.file.size).toBe(file.size)
  })

  it('retries a part with backoff after server errors and an expired URL (403)', async () => {
    const t = await asAdmin()
    const file = fileOf(PART * 2)
    const fails = [503, 403, 500]
    const urls: string[] = []
    const waits: number[] = []
    const transport = async (r: Request) => {
      if (isPart(r) && r.url.includes('/2?')) {
        urls.push(r.url)
        const status = fails.shift()
        if (status) return new Response(null, { status })
      }
      return mock(r)
    }
    const job = await uploadFile(file, await sessionFor(t.id, file), {
      transport,
      wait: async (ms) => {
        waits.push(ms)
      },
    })
    expect(job.stage).toBe('probe')
    expect(waits).toHaveLength(3)
    expect(urls).toHaveLength(4)
  })

  it('gives up on a refused part, and after six attempts', async () => {
    const t = await asAdmin()
    const file = fileOf(PART)
    const s = await sessionFor(t.id, file)
    const refused = (r: Request) =>
      isPart(r) ? Promise.resolve(new Response(null, { status: 400 })) : mock(r)
    let calls = 0
    await expect(uploadFile(file, s, { transport: refused, wait: noWait })).rejects.toMatchObject({
      status: 400,
    })
    const down = (r: Request) => {
      if (isPart(r)) {
        calls += 1
        return Promise.resolve(new Response(null, { status: 502 }))
      }
      return mock(r)
    }
    await expect(uploadFile(file, s, { transport: down, wait: noWait })).rejects.toBeInstanceOf(
      ApiError,
    )
    expect(calls).toBe(6)
  })

  it('storage refuses bytes that are not the ones hashed', async () => {
    const t = await asAdmin()
    const file = fileOf(PART)
    const tamper = async (r: Request) => {
      if (!isPart(r)) return mock(r)
      const bytes = new Uint8Array(await r.arrayBuffer())
      bytes[0] = bytes[0]! ^ 0xff
      return mock(new Request(r.url, { method: 'PUT', body: bytes, headers: r.headers }))
    }
    await expect(
      uploadFile(file, await sessionFor(t.id, file), { transport: tamper, wait: noWait }),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('waits for the network to come back without spending attempts', async () => {
    const t = await asAdmin()
    const file = fileOf(PART)
    let offline = true
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !offline })
    let tries = 0
    const transport = (r: Request) => {
      if (isPart(r) && offline) {
        tries += 1
        setTimeout(() => {
          offline = false
          window.dispatchEvent(new Event('online'))
        }, 10)
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      return mock(r)
    }
    try {
      const job = await uploadFile(file, await sessionFor(t.id, file), { transport, wait: noWait })
      expect(job.stage).toBe('probe')
      expect(tries).toBe(1)
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    }
  })

  it('pauses, then resumes (as after a reload) from what storage holds', async () => {
    const t = await asAdmin()
    const file = fileOf(PART * 4)
    const ac = new AbortController()
    let stored = 0
    const transport = async (r: Request) => {
      const res = await mock(r)
      if (isPart(r) && res.ok && ++stored === 2) ac.abort()
      return res
    }
    await expect(
      uploadFile(file, await sessionFor(t.id, file), { signal: ac.signal, parallel: 1, transport }),
    ).rejects.toBeTruthy()
    // Choosing the same file again: the same session, two parts already stored.
    const again = await sessionFor(t.id, file)
    expect(again.parts.filter((p) => p.done)).toHaveLength(2)
    expect(again.parts[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    const sent: string[] = []
    const job = await uploadFile(file, again, {
      transport: (r) => {
        if (isPart(r)) sent.push(r.url)
        return mock(r)
      },
    })
    expect(sent).toHaveLength(2)
    expect(job.file.size).toBe(file.size)
  })

  it('cancelling drops the stored parts', async () => {
    const t = await asAdmin()
    const file = fileOf(PART * 2)
    const s = await sessionFor(t.id, file)
    const { cancelUpload } = await import('@/lib/api/studio')
    await cancelUpload(s.id)
    await expect(cancelUpload(s.id)).rejects.toMatchObject({ code: 'UPLOAD_CLOSED' })
    const fresh = await sessionFor(t.id, file)
    expect(fresh.id).not.toBe(s.id)
  })
})

describe('metered connections', () => {
  const set = (c: object | undefined) =>
    Object.defineProperty(navigator, 'connection', { configurable: true, value: c })
  afterEach(() => set(undefined))

  it('warns on mobile data, Data Saver or a slow link, not on Wi-Fi', () => {
    set(undefined)
    expect(meteredConnection()).toBe(false)
    set({ type: 'wifi', effectiveType: '4g' })
    expect(meteredConnection()).toBe(false)
    set({ type: 'cellular' })
    expect(meteredConnection()).toBe(true)
    set({ saveData: true })
    expect(meteredConnection()).toBe(true)
    set({ effectiveType: '3g' })
    expect(meteredConnection()).toBe(true)
  })
})

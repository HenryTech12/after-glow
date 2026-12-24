import { beforeEach, describe, expect, it } from 'vitest'

import { api } from '@/lib/api/client'
import { downloadsApi } from '@/lib/api/downloads'
import { offlineMaster, playlistFiles } from '@/lib/downloads/manager'
import { inWindow } from '@/lib/downloads/store'
import { resetAccounts } from '@/mocks/data/accounts'
import { allTitles, findTitle } from '@/mocks/data/catalogue'
import { MAX_ACTIVE, resetDownloads } from '@/mocks/data/downloads'

import { signUpAndVerify } from './utils/accounts'

async function signUp(email: string) {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: 'films4ever', display_name: 'Dee' })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
}

beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetDownloads()
})

describe('download helpers', () => {
  it('lists every file of a media playlist, init segment first', () => {
    const text =
      '#EXTM3U\n#EXT-X-MAP:URI="init_2.mp4"\n#EXTINF:4,\nseg_000.m4s\n#EXTINF:4,\nseg_001.m4s\n#EXT-X-ENDLIST\n'
    expect(playlistFiles('/media/sample/h264/240p/index.m3u8', text)).toEqual([
      '/media/sample/h264/240p/init_2.mp4',
      '/media/sample/h264/240p/seg_000.m4s',
      '/media/sample/h264/240p/seg_001.m4s',
    ])
  })
  it('night windows wrap past midnight', () => {
    expect(inWindow(2, 1, 6)).toBe(true)
    expect(inWindow(7, 1, 6)).toBe(false)
    expect(inWindow(23, 22, 5)).toBe(true)
    expect(inWindow(3, 22, 5)).toBe(true)
    expect(inWindow(12, 22, 5)).toBe(false)
  })
})

describe('download licences', () => {
  it('are for accounts only', async () => {
    await expect(downloadsApi.options('okada-kings')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
    })
  })

  it('offer each quality with the size of the whole title, and expire after 30 days', async () => {
    await signUp('dee@example.com')
    const { items } = await downloadsApi.options('okada-kings')
    expect(items.map((o) => o.height)).toEqual([240, 360, 480, 720])
    expect(items[1]!.size_bytes).toBeGreaterThan(items[0]!.size_bytes)
    const l = await downloadsApi.create({ title_id: 'okada-kings', episode_id: null, height: 240 })
    expect(Date.parse(l.expires_at) - Date.parse(l.created_at)).toBe(30 * 86_400_000)
    expect(l.playlists.video).toMatch(/^\/media\/sample\/h264\/240p\/index\.m3u8\?expires=/)
    const master = offlineMaster(l, 'https://app.test')
    expect(master).toContain('https://app.test/media/sample/h264/240p/index.m3u8')
    expect(master).not.toContain('360p')
    expect((await downloadsApi.list()).items).toHaveLength(1)
  })

  it('refuse titles whose rights do not allow downloads, and bad qualities', async () => {
    await signUp('dee@example.com')
    const blocked = allTitles().find((t) => !findTitle(t.id)?.downloads_allowed)
    expect(blocked).toBeDefined()
    await expect(downloadsApi.options(blocked!.id)).rejects.toMatchObject({
      code: 'DOWNLOADS_NOT_ALLOWED',
      status: 403,
    })
    await expect(
      downloadsApi.create({ title_id: 'okada-kings', episode_id: null, height: 1080 }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
  })

  it(`stop at ${MAX_ACTIVE} per account`, async () => {
    await signUp('dee@example.com')
    // Every downloadable movie, and every episode of downloadable series.
    const pairs = allTitles().flatMap((t): { title_id: string; episode_id: string | null }[] => {
      const d = findTitle(t.id)
      if (!d?.downloads_allowed) return []
      return d.kind === 'movie'
        ? [{ title_id: d.id, episode_id: null }]
        : d.seasons.flatMap((s) => s.episodes.map((e) => ({ title_id: d.id, episode_id: e.id })))
    })
    expect(pairs.length).toBeGreaterThan(MAX_ACTIVE)
    for (const p of pairs.slice(0, MAX_ACTIVE)) await downloadsApi.create({ ...p, height: 240 })
    await expect(downloadsApi.create({ ...pairs[MAX_ACTIVE]!, height: 240 })).rejects.toMatchObject(
      {
        code: 'DOWNLOAD_LIMIT',
      },
    )
  })
})

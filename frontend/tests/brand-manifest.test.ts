import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('brand config', () => {
  it('defaults to Afterglow', async () => {
    vi.stubEnv('NEXT_PUBLIC_BRAND_NAME', '')
    const { BRAND_NAME } = await import('@/lib/brand')
    expect(BRAND_NAME).toBe('Afterglow')
  })

  it('renames everywhere from one env value, including the PWA manifest', async () => {
    vi.stubEnv('NEXT_PUBLIC_BRAND_NAME', 'Lumen')
    const { BRAND_NAME } = await import('@/lib/brand')
    const { default: manifest } = await import('@/app/manifest')
    expect(BRAND_NAME).toBe('Lumen')
    expect(manifest().name).toBe('Lumen')
  })
})

describe('web app manifest', () => {
  it('is installable: standalone, start URL, 192/512 and maskable icons', async () => {
    const { default: manifest } = await import('@/app/manifest')
    const m = manifest()
    expect(m.display).toBe('standalone')
    expect(m.start_url).toMatch(/^\/home/)
    const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`)
    expect(sizes).toEqual(
      expect.arrayContaining(['192x192:any', '512x512:any', '512x512:maskable']),
    )
    expect(m.theme_color).toBe('#090909')
  })
})

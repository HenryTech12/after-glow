import { afterEach, describe, expect, it, vi } from 'vitest'

// D-099: a deployed (live) build turns off every feature without a backend; the preview keeps all.
async function load(mode: 'live' | 'mock') {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_API_MODE', mode)
  const features = await import('@/lib/features')
  const nav = await import('@/lib/navigation')
  return { ...features, ...nav }
}

afterEach(() => vi.unstubAllEnvs())

describe('features by build', () => {
  it('a deployed build has none of the unbuilt features', async () => {
    const { FEATURES } = await load('live')
    expect(Object.values(FEATURES).every((on) => on === false)).toBe(true)
  })

  it('a deployed build turns food ordering on only with its flag (D-129)', async () => {
    vi.stubEnv('NEXT_PUBLIC_FOOD_ENABLED', 'true')
    const { FEATURES } = await load('live')
    expect(FEATURES.food).toBe(true)
    expect(FEATURES.downloads).toBe(false)
  })

  it('the preview build keeps them all', async () => {
    const { FEATURES } = await load('mock')
    expect(Object.values(FEATURES).every((on) => on === true)).toBe(true)
  })

  it('deployed navigation has no Community or Downloads, and Watch Party stays one tap away', async () => {
    const { PRIMARY_NAV, MOBILE_NAV, SHOW_DOWNLOADS } = await load('live')
    expect(PRIMARY_NAV.map((i) => i.href)).not.toContain('/community')
    expect(PRIMARY_NAV.map((i) => i.href)).toContain('/parties')
    expect(MOBILE_NAV.map((i) => i.href)).toEqual([
      '/home',
      '/discover',
      '/parties',
      '/mylist',
      '/settings',
    ])
    expect(SHOW_DOWNLOADS).toBe(false)
  })

  it('preview navigation is the spec’s (Community in both bars, Downloads on desktop)', async () => {
    const { PRIMARY_NAV, MOBILE_NAV, SHOW_DOWNLOADS } = await load('mock')
    expect(PRIMARY_NAV.map((i) => i.label)).toEqual([
      'Home',
      'Movies',
      'Series',
      'Anime',
      'Discover',
      'Community',
      'Watch Party',
    ])
    expect(MOBILE_NAV.map((i) => i.href)).toEqual([
      '/home',
      '/discover',
      '/community',
      '/mylist',
      '/settings',
    ])
    expect(SHOW_DOWNLOADS).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'

import { isActivePath, MOBILE_NAV, PRIMARY_NAV } from '@/lib/navigation'

describe('navigation config', () => {
  it('orders the desktop nav as specified', () => {
    expect(PRIMARY_NAV.map((i) => i.label)).toEqual([
      'Home',
      'Movies',
      'Series',
      'Anime',
      'Discover',
      'Community',
      'Watch Party',
    ])
  })

  it('orders the mobile bottom nav as specified', () => {
    expect(MOBILE_NAV.map((i) => i.label)).toEqual([
      'Home',
      'Discover',
      'Community',
      'Watchlist',
      'Profile',
    ])
  })
})

describe('isActivePath', () => {
  it('matches the exact route and its children', () => {
    expect(isActivePath('/parties', '/parties')).toBe(true)
    expect(isActivePath('/parties/abc', '/parties')).toBe(true)
  })

  it('does not match sibling routes sharing a prefix', () => {
    expect(isActivePath('/series-extra', '/series')).toBe(false)
    expect(isActivePath('/home', '/movies')).toBe(false)
    expect(isActivePath(null, '/home')).toBe(false)
  })
})

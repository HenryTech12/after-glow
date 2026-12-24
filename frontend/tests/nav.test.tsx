import { act, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { BottomNav } from '@/components/nav/BottomNav'
import { AccountLinks } from '@/components/nav/AccountLinks'
import { TopNav } from '@/components/nav/TopNav'

const pathname = vi.hoisted(() => ({ current: '/home' }))
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }))

beforeEach(() => {
  pathname.current = '/home'
  Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true })
})

describe('TopNav', () => {
  it('renders every primary destination and marks the current one', () => {
    pathname.current = '/parties/xyz'
    render(<TopNav account={<AccountLinks />} />)
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual([
      'Home',
      'Movies',
      'Series',
      'Anime',
      'Discover',
      'Community',
      'Watch Party',
    ])
    expect(within(nav).getByRole('link', { name: 'Watch Party' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(nav).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')
  })

  it('exposes search, notifications, downloads and profile with accessible names', () => {
    render(<TopNav account={<AccountLinks />} />)
    for (const name of ['Search', 'Notifications', 'Downloads', 'Profile and settings']) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument()
    }
  })

  it('is transparent at the top and turns into a solid bar after scrolling', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    render(<TopNav account={<AccountLinks />} />)
    const header = screen.getByRole('banner')
    expect(header).toHaveAttribute('data-scrolled', 'false')

    act(() => {
      window.scrollY = 200
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header).toHaveAttribute('data-scrolled', 'true')
    expect(header.className).toContain('bar')
  })
})

describe('BottomNav', () => {
  it('shows the five mobile destinations with the active one marked', () => {
    pathname.current = '/mylist'
    render(<BottomNav />)
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual([
      'Home',
      'Discover',
      'Community',
      'Watchlist',
      'Profile',
    ])
    expect(screen.getByRole('link', { name: 'Watchlist' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')
  })
})

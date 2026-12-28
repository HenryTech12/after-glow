import { FEATURES } from './features'

export type NavIcon =
  | 'home'
  | 'film'
  | 'series'
  | 'anime'
  | 'discover'
  | 'community'
  | 'party'
  | 'watchlist'
  | 'profile'
  | 'search'
  | 'bell'
  | 'download'

export interface NavItem {
  href: string
  label: string
  icon: NavIcon
}

/** Desktop top navigation, in order. */
export const PRIMARY_NAV: readonly NavItem[] = [
  { href: '/home', label: 'Home', icon: 'home' },
  { href: '/movies', label: 'Movies', icon: 'film' },
  { href: '/series', label: 'Series', icon: 'series' },
  { href: '/anime', label: 'Anime', icon: 'anime' },
  { href: '/discover', label: 'Discover', icon: 'discover' },
  ...(FEATURES.community
    ? [{ href: '/community', label: 'Community', icon: 'community' } as const]
    : []),
  { href: '/parties', label: 'Watch Party', icon: 'party' },
]

/** Desktop utility actions on the right of the top bar. */
export const UTILITY_NAV = {
  search: { href: '/search', label: 'Search', icon: 'search' },
  notifications: { href: '/notifications', label: 'Notifications', icon: 'bell' },
  downloads: { href: '/offline', label: 'Downloads', icon: 'download' },
  profile: { href: '/settings', label: 'Profile and settings', icon: 'profile' },
} as const satisfies Record<string, NavItem>

/** Whether the top bar shows the Downloads action (D-099). */
export const SHOW_DOWNLOADS = FEATURES.downloads

/**
 * Mobile bottom navigation. Watch Parties live inside Community; where Community is not built
 * yet (a deployed build, D-099) Watch Party takes its place, so parties stay one tap away.
 */
export const MOBILE_NAV: readonly NavItem[] = [
  { href: '/home', label: 'Home', icon: 'home' },
  { href: '/discover', label: 'Discover', icon: 'discover' },
  FEATURES.community
    ? { href: '/community', label: 'Community', icon: 'community' }
    : { href: '/parties', label: 'Watch Party', icon: 'party' },
  { href: '/mylist', label: 'Watchlist', icon: 'watchlist' },
  { href: '/settings', label: 'Profile', icon: 'profile' },
]

export function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false
  return pathname === href || pathname.startsWith(`${href}/`)
}

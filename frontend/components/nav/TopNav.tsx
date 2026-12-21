'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Icon } from '@/components/ui/Icon'
import { Wordmark } from '@/components/ui/Wordmark'
import { useScrolled } from '@/lib/hooks/useScrolled'
import { isActivePath, PRIMARY_NAV, UTILITY_NAV, type NavItem } from '@/lib/navigation'

function IconLink({ item }: { item: NavItem }) {
  const pathname = usePathname()
  const active = isActivePath(pathname, item.href)
  return (
    <Link
      href={item.href}
      aria-label={item.label}
      aria-current={active ? 'page' : undefined}
      title={item.label}
      className={`inline-flex size-11 items-center justify-center rounded-full transition-colors duration-(--dur-fast) hover:bg-white/8 ${
        active ? 'text-text' : 'text-text-2 hover:text-text'
      }`}
    >
      <Icon name={item.icon} className="size-[22px]" />
    </Link>
  )
}

/**
 * Top bar: transparent over the hero, solid glass once the page scrolls.
 * Desktop shows the full navigation; mobile keeps the wordmark, search and notifications.
 */
export function TopNav() {
  const pathname = usePathname()
  const scrolled = useScrolled()

  return (
    <header
      data-scrolled={scrolled ? 'true' : 'false'}
      className={`page-gutter fixed inset-x-0 top-0 z-(--z-nav) flex h-(--nav-height) items-center gap-6 border-b pt-[env(safe-area-inset-top)] transition-[background-color,border-color] duration-(--dur-base) ${
        scrolled
          ? 'glass'
          : 'border-transparent bg-gradient-to-b from-black/70 via-black/25 to-transparent'
      }`}
    >
      <Wordmark />

      <nav aria-label="Primary" className="hidden lg:block">
        <ul className="flex items-center gap-1">
          {PRIMARY_NAV.map((item) => {
            const active = isActivePath(pathname, item.href)
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`relative inline-flex min-h-11 items-center rounded-full px-3 text-sm transition-colors duration-(--dur-fast) ${
                    active ? 'text-text font-semibold' : 'text-text-2 hover:text-text'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="bg-accent absolute inset-x-3 -bottom-0.5 h-0.5 rounded-full"
                    />
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>

      <div className="ml-auto flex items-center gap-1">
        <IconLink item={UTILITY_NAV.search} />
        <IconLink item={UTILITY_NAV.notifications} />
        {/* Kept on phones too: Downloads has no other entry point there (see DECISIONS D-009). */}
        <IconLink item={UTILITY_NAV.downloads} />
        <Link
          href={UTILITY_NAV.profile.href}
          aria-label={UTILITY_NAV.profile.label}
          aria-current={isActivePath(pathname, UTILITY_NAV.profile.href) ? 'page' : undefined}
          className="ml-1 hidden size-11 items-center justify-center md:inline-flex"
        >
          <span className="border-border-strong bg-surface-2 text-text-2 inline-flex size-8 items-center justify-center rounded-full border">
            <Icon name="profile" className="size-[18px]" />
          </span>
        </Link>
      </div>
    </header>
  )
}

'use client'

import { m } from 'framer-motion'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Icon } from '@/components/ui/Icon'
import { isActivePath, MOBILE_NAV } from '@/lib/navigation'

/** Mobile glass bottom bar. Hidden from md up, where the top nav carries everything. */
export function BottomNav() {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Primary"
      className="glass fixed inset-x-0 bottom-0 z-(--z-nav) border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="mx-auto grid h-(--bottom-nav-height) max-w-lg grid-cols-5">
        {MOBILE_NAV.map((item) => {
          const active = isActivePath(pathname, item.href)
          return (
            <li key={item.href} className="relative">
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex h-full min-h-11 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors duration-(--dur-fast) ${
                  active ? 'text-text' : 'text-muted'
                }`}
              >
                {active && (
                  <m.span
                    layoutId="bottom-nav-active"
                    aria-hidden="true"
                    className="bg-accent absolute top-0 h-0.5 w-8 rounded-full"
                    transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                  />
                )}
                <Icon name={item.icon} className="size-6" />
                <span>{item.label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

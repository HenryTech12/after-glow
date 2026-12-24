'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Icon } from '@/components/ui/Icon'
import { isActivePath, MOBILE_NAV } from '@/lib/navigation'

/** Mobile bottom bar (near-opaque, blurred). Hidden from md up, where the top nav carries everything. */
export function BottomNav() {
  const pathname = usePathname()
  const activeIndex = MOBILE_NAV.findIndex((item) => isActivePath(pathname, item.href))

  return (
    <nav
      aria-label="Primary"
      className="bar fixed inset-x-0 bottom-0 z-(--z-nav) border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="relative mx-auto grid h-(--bottom-nav-height) max-w-lg grid-cols-5">
        {/* One indicator that slides between tabs on the compositor (transform only), so the
            nav loads no animation library (D-035). Hidden when no tab matches the route. */}
        <li
          aria-hidden="true"
          data-testid="bottom-nav-indicator"
          className="pointer-events-none absolute top-0 left-0 flex h-0.5 w-1/5 justify-center transition-[transform,opacity] duration-(--dur-base) ease-(--ease-out) motion-reduce:transition-none"
          style={{
            transform: `translateX(${Math.max(activeIndex, 0) * 100}%)`,
            opacity: activeIndex < 0 ? 0 : 1,
          }}
        >
          <span className="bg-accent h-0.5 w-8 rounded-full" />
        </li>
        {MOBILE_NAV.map((item) => {
          const active = isActivePath(pathname, item.href)
          return (
            <li key={item.href} className="relative">
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex h-full min-h-11 flex-col items-center justify-start gap-1 pt-2.5 text-[11px] leading-4 font-medium transition-colors duration-(--dur-fast) ${
                  active ? 'text-text' : 'text-muted'
                }`}
              >
                {/* Pinned from the top, not centred with the label: a label parsed a frame later
                    must not move the icon (CLS, D-050). */}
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

import Link from 'next/link'
import type { ReactNode } from 'react'
import { InlineScript } from '@/components/ui/InlineScript'

import { LanguagePicker } from '@/components/marketing/LanguagePicker'
import { MarketingHeader } from '@/components/nav/MarketingHeader'
import { Wordmark } from '@/components/ui/Wordmark'
import { BRAND_NAME } from '@/lib/brand'
import { marketingScript } from '@/lib/i18n/landing'

const PAGES = [
  { href: '/experience', label: 'Experience' },
  { href: '/together', label: 'Together' },
  { href: '/technology', label: 'Technology' },
]

/** Signed-out marketing pages (spec 8.1, 9): their own header and footer, no app chrome. */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <InlineScript code={marketingScript} />
      <MarketingHeader>
        <Wordmark href="/" />
        <nav aria-label="Discover" className="ml-4 hidden gap-1 md:flex">
          {PAGES.map((p) => (
            <Link
              key={p.href}
              href={p.href}
              className="text-text-2 hover:text-text rounded-full px-3 py-2 text-sm"
            >
              {p.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {/* Under 640 px the header has room for the wordmark and Get started only: the
              picker moves to the top of the footer (D-059). */}
          <div className="hidden sm:block">
            <LanguagePicker />
          </div>
          <Link
            href="/login"
            className="hidden min-h-11 items-center rounded-full px-4 text-sm font-medium hover:bg-white/10 sm:inline-flex"
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="bg-accent hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold whitespace-nowrap"
          >
            Get started
          </Link>
        </div>
      </MarketingHeader>
      <main id="main">{children}</main>
      <footer className="page-gutter border-border mt-10 flex flex-col gap-6 border-t py-10 text-sm">
        <div className="sm:hidden">
          <LanguagePicker />
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          {[
            ...PAGES,
            { href: '/help', label: 'Help' },
            { href: '/privacy', label: 'Privacy' },
            { href: '/terms', label: 'Terms' },
            { href: '/creators', label: 'For creators' },
          ].map((p) => (
            <Link
              key={p.href}
              href={p.href}
              className="text-text-2 hover:text-text inline-flex min-h-11 items-center"
            >
              {p.label}
            </Link>
          ))}
        </nav>
        <p className="text-muted">
          © {new Date().getFullYear()} {BRAND_NAME}. Artwork on these pages is original and
          generated; no real film posters or stills. The scroll films are placeholders drawn from
          code until the final footage is ready.
        </p>
      </footer>
    </>
  )
}

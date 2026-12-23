import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'

import { bricolage, inter } from '@/app/fonts'
import { Providers } from '@/app/providers'
import { OfflineBanner } from '@/components/ui/OfflineBanner'
import { BRAND_DESCRIPTION, BRAND_NAME, BRAND_TAGLINE, THEME_COLOR } from '@/lib/brand'
import { ServiceWorkerRegistrar } from '@/lib/pwa/ServiceWorkerRegistrar'

import './globals.css'

export const metadata: Metadata = {
  title: { default: `${BRAND_NAME}: ${BRAND_TAGLINE}`, template: `%s · ${BRAND_NAME}` },
  description: BRAND_DESCRIPTION,
  applicationName: BRAND_NAME,
  appleWebApp: { capable: true, title: BRAND_NAME, statusBarStyle: 'black-translucent' },
  formatDetection: { telephone: false },
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
}

export const viewport: Viewport = {
  themeColor: THEME_COLOR,
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning: Home's pre-paint script marks <html> when the device has saved
    // progress (lib/home-personal.ts); only attributes on this element are exempt.
    <html lang="en" className={`${inter.variable} ${bricolage.variable}`} suppressHydrationWarning>
      <body>
        <a
          href="#main"
          className="bg-accent text-text sr-only z-(--z-toast) rounded-full px-5 py-3 font-semibold focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
        <OfflineBanner />
        <ServiceWorkerRegistrar />
      </body>
    </html>
  )
}

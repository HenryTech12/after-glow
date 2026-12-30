import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { PreviewConsent } from './PreviewConsent'

export const metadata: Metadata = {
  title: 'Chowdeck (preview stand-in)',
  robots: { index: false, follow: false },
}

/** The preview build's stand-in for Chowdeck's consent page (P5). A deployed build has no
 * mock, so there it does not exist. */
export default function ChowdeckPreviewPage() {
  if (process.env.NEXT_PUBLIC_API_MODE === 'live') notFound()
  return <PreviewConsent />
}

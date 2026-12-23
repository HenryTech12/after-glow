import type { Metadata } from 'next'

import { Prose } from '@/components/marketing/Prose'
import { BRAND_NAME } from '@/lib/brand'

export const metadata: Metadata = { title: 'Terms' }

export default function TermsPage() {
  return (
    <Prose
      title="Terms"
      intro="A plain-language summary of the rules. This is a draft: the binding terms, reviewed by counsel, will be published before launch."
    >
      <h2>Using {BRAND_NAME}</h2>
      <ul>
        <li>
          Watch for your own personal use. Titles are licensed by their owners for certain
          countries, ages and dates.
        </li>
        <li>
          Downloads stay inside the app on your device and expire; clips are short, watermarked and
          only where allowed.
        </li>
        <li>
          Don’t share, record or redistribute films, and don’t try to get around regional or age
          limits.
        </li>
      </ul>
      <h2>Community</h2>
      <ul>
        <li>Be kind. No harassment, hate, threats or spam.</li>
        <li>
          Mark spoilers. Report anything that breaks these rules; moderators review every report.
        </li>
        <li>We may remove content or close accounts that break the rules.</li>
      </ul>
      <h2>Your account</h2>
      <p>Keep your password safe. You can delete your account at any time from Settings.</p>
    </Prose>
  )
}

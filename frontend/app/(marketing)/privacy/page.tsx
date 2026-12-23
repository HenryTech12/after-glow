import type { Metadata } from 'next'
import Link from 'next/link'

import { Prose } from '@/components/marketing/Prose'
import { BRAND_NAME } from '@/lib/brand'

export const metadata: Metadata = { title: 'Privacy' }

export default function PrivacyPage() {
  return (
    <Prose
      title="Privacy"
      intro="A plain-language summary of how we handle your information. This is a draft: the full policy, reviewed by counsel, will be published before launch."
    >
      <h2>What we keep</h2>
      <ul>
        <li>
          Your account: email, name, password (stored only as a secure hash) and the profiles you
          create.
        </li>
        <li>What you watch and where you stopped, so you can resume and get better suggestions.</li>
        <li>What you post: comments, reviews, group messages, and the reports you file.</li>
        <li>
          Your settings: data mode, subtitles, notifications, quiet hours and privacy choices.
        </li>
      </ul>
      <h2>Private by default</h2>
      <p>
        Your viewing history is private. Your Movie Circle comments are private unless you choose
        Anonymous or Public. You decide who can invite you to watch parties.
      </p>
      <h2>Your controls</h2>
      <p>
        In <Link href="/settings">Settings</Link> you can export your data, sign out of every
        device, and delete your account and everything in it.
      </p>
      <h2>What we never do</h2>
      <p>
        {BRAND_NAME} does not sell your personal information, and we do not send your details to
        outside services unless you ask us to.
      </p>
    </Prose>
  )
}

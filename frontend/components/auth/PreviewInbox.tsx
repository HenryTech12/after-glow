'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { API_MODE, api } from '@/lib/api/client'

type Mail = Awaited<ReturnType<typeof api.previewOutbox>>['items'][number]

/**
 * Mock mode sends no email, so account emails are shown here instead, clearly marked as a
 * preview. With the live API (Increment 4, email in Increment 12) this renders nothing.
 */
export function PreviewInbox({ email, refresh = 0 }: { email: string; refresh?: number }) {
  const [mails, setMails] = useState<Mail[] | null>(null)
  useEffect(() => {
    if (API_MODE !== 'mock' || !email) return
    let live = true
    api
      .previewOutbox(email)
      .then((r) => live && setMails(r.items))
      .catch(() => live && setMails([]))
    return () => {
      live = false
    }
  }, [email, refresh])
  if (API_MODE !== 'mock' || !email || mails === null) return null
  return (
    <section
      aria-labelledby="preview-inbox"
      className="border-gold/40 bg-gold/5 mt-6 rounded-2xl border border-dashed p-4"
    >
      <h2 id="preview-inbox" className="text-gold-text text-sm font-semibold">
        Preview inbox
      </h2>
      <p className="text-text-2 mt-1 text-sm">
        This preview runs without a mail server, so nothing was sent. These are the emails {email}{' '}
        would receive.
      </p>
      {mails.length === 0 ? (
        <p className="text-muted mt-3 text-sm">No emails yet.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {mails.slice(0, 3).map((m) => (
            <li key={m.id} className="bg-surface-2 rounded-xl p-3">
              <p className="font-semibold">{m.subject}</p>
              <p className="text-text-2 mt-1 text-sm">{m.text}</p>
              <Link
                href={m.link}
                className="text-accent-text mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline-offset-4 hover:underline"
              >
                Open the link in this email
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

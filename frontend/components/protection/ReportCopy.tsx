'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Dialog } from '@/components/ui/Dialog'
import { ApiError } from '@/lib/api/client'
import { protectionApi } from '@/lib/api/protection'
import type { PiracyPlatform, TitleDetail } from '@/lib/api/types'
import { useSession } from '@/lib/session'

const PLATFORMS: { value: PiracyPlatform | ''; label: string }[] = [
  { value: '', label: 'Work it out from the link' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'website', label: 'A website' },
]

/**
 * "Report a pirated copy" (P4, D-124): a viewer pastes the link to a copy they found; it joins
 * the copy's takedown case in Studio. Accounts only, so reports can be limited and counted once.
 */
export default function ReportCopy({ title }: { title: TitleDetail }) {
  const { info } = useSession()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [platform, setPlatform] = useState<PiracyPlatform | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  const close = () => {
    setOpen(false)
    setError('')
    if (sent) {
      setUrl('')
      setNote('')
      setPlatform('')
      setSent(false)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await protectionApi.report({
        title_id: title.id,
        url: url.trim(),
        platform: platform || null,
        note,
      })
      setSent(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That didn’t send. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Pirated copies" className="text-muted text-sm">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hover:text-text min-h-11 underline underline-offset-4"
      >
        Report a pirated copy
      </button>
      <Dialog
        open={open}
        onClose={close}
        title="Report a pirated copy"
        description={`Seen ${title.title} somewhere it shouldn’t be? Send us the link and we’ll take it up with the platform.`}
      >
        {!info.user ? (
          <p className="text-text-2">
            <Link href={`/login?next=/title/${title.slug}`} className="text-accent-text underline">
              Sign in
            </Link>{' '}
            to report a copy. We never need your details to act on it, and the platform isn’t told
            who reported it.
          </p>
        ) : sent ? (
          <div className="flex flex-col gap-4" role="status">
            <p className="text-text">Thank you. We’ve added it to the case for this copy.</p>
            <button
              type="button"
              onClick={close}
              className="bg-accent text-text min-h-11 rounded-full px-5 font-semibold"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <label className="flex flex-col gap-1">
              <span className="text-text-2 font-medium">Link to the copy</span>
              <input
                type="url"
                inputMode="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://"
                aria-invalid={!!error || undefined}
                aria-describedby={error ? 'report-copy-error' : undefined}
                className="bg-surface-2 border-border text-text min-h-11 rounded-xl border px-3"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-text-2 font-medium">Where is it?</span>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as PiracyPlatform | '')}
                className="bg-surface-2 border-border text-text min-h-11 rounded-xl border px-3"
              >
                {PLATFORMS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-text-2 font-medium">Anything else? (optional)</span>
              <textarea
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                className="bg-surface-2 border-border text-text rounded-xl border px-3 py-2"
              />
            </label>
            <p className="text-muted text-xs">
              Paste the link only: please don’t download or share the copy. We never open links on
              your behalf.
            </p>
            {error && (
              <p id="report-copy-error" role="alert" className="text-accent-text">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy || url.trim().length < 8}
              className="bg-accent text-text min-h-11 rounded-full px-5 font-semibold disabled:opacity-50"
            >
              {busy ? 'Sending…' : 'Send report'}
            </button>
          </form>
        )}
      </Dialog>
    </section>
  )
}

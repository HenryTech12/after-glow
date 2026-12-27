'use client'

import { useEffect, useId, useState } from 'react'

import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { Party, Person } from '@/lib/api/types'

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const MAX_EMAILS = 10

/** "Invite more" for the host (spec 8.9): people you've watched with, email, or the household.
 *  Email invites never say whether an address has an account (D-080). */
export function InviteMore({ party, onChange }: { party: Party; onChange: (p: Party) => void }) {
  const emailsId = useId()
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState<Person[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [emails, setEmails] = useState('')
  const [household, setHousehold] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!open || people) return
    const ac = new AbortController()
    socialApi
      .partyPeople(ac.signal)
      .then((r) => setPeople(r.items))
      .catch(() => setPeople([]))
    return () => ac.abort()
  }, [open, people])

  const already = new Set([
    party.host.id,
    ...party.members.map((m) => m.id),
    ...party.invited.map((m) => m.id),
  ])
  const choices = (people ?? []).filter((p) => !already.has(p.id))

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    const list = emails
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean)
    if (list.some((x) => !EMAIL.test(x))) {
      setMessage({ ok: false, text: 'Check the email addresses: one of them is not complete.' })
      return
    }
    if (list.length > MAX_EMAILS) {
      setMessage({ ok: false, text: `Invite up to ${MAX_EMAILS} email addresses at a time.` })
      return
    }
    if (!picked.length && !list.length && !household) {
      setMessage({ ok: false, text: 'Pick someone, add an email, or invite your household.' })
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      onChange(await socialApi.invite(party.id, { people: picked, emails: list, household }))
      setPicked([])
      setEmails('')
      setHousehold(false)
      setMessage({ ok: true, text: 'Invites sent.' })
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Invites not sent. Try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="border-border min-h-11 self-start rounded-full border px-4 text-sm font-semibold"
      >
        Invite more
      </button>
    )
  }

  return (
    <form
      onSubmit={send}
      aria-label="Invite more"
      className="bg-surface flex flex-col gap-3 rounded-2xl p-4"
    >
      <h3 className="font-semibold">Invite more</h3>
      {people === null ? (
        <p className="text-text-2 text-sm">Loading people…</p>
      ) : choices.length ? (
        <ul className="flex flex-wrap gap-2">
          {choices.map((p) => {
            const on = picked.includes(p.id)
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setPicked((x) => (on ? x.filter((id) => id !== p.id) : [...x, p.id]))
                  }
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full pr-4 pl-1 text-sm ${on ? 'bg-text text-bg' : 'bg-surface-2'}`}
                >
                  <PersonAvatar person={p} size="sm" />
                  {p.name}
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-text-2 text-sm">
          No one else you’ve watched with. Invite by email below.
        </p>
      )}
      <label htmlFor={emailsId} className="text-sm font-semibold">
        Invite by email
      </label>
      <input
        id={emailsId}
        type="text"
        inputMode="email"
        autoComplete="off"
        value={emails}
        onChange={(e) => setEmails(e.target.value)}
        placeholder="name@example.com"
        className="bg-surface-2 border-border min-h-11 rounded-xl border px-3"
      />
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={household}
          onChange={(e) => setHousehold(e.target.checked)}
          className="accent-accent size-5"
        />
        Invite the other profiles on this account
      </label>
      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={`text-sm ${message.ok ? 'text-gold-text' : 'text-accent-text'}`}
        >
          {message.text}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-60"
        >
          {busy ? 'Sending…' : 'Send invites'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="min-h-11 rounded-full px-4 text-sm"
        >
          Close
        </button>
      </div>
    </form>
  )
}

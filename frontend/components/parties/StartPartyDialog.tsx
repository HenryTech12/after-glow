'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { PersonAvatar } from '@/components/social/PersonAvatar'
import { Dialog } from '@/components/ui/Dialog'
import { ApiError, api } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { Person, TitleSummary } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { useDebounced } from '@/lib/hooks/useDebounced'

type When = 'now' | 'later'

/** Local "YYYY-MM-DDTHH:mm" for a datetime-local input, an hour from now by default. */
function localInputValue(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function StartPartyDialog({
  open,
  onClose,
  initialTitle,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  initialTitle?: string | null
  onCreated: (partyId: string, startsNow: boolean) => void
}) {
  const router = useRouter()
  const searchId = useId()
  const whenId = useId()
  const [query, setQuery] = useState('')
  const debounced = useDebounced(query, 200)
  const [results, setResults] = useState<TitleSummary[]>([])
  const [chosen, setChosen] = useState<TitleSummary | null>(null)
  const [when, setWhen] = useState<When>('now')
  const [at, setAt] = useState(() => localInputValue(Date.now() + 3_600_000))
  const [minAt] = useState(() => localInputValue(Date.now()))
  const [people, setPeople] = useState<Person[] | null>(null)
  const [invite, setInvite] = useState<string[]>([])
  const [emails, setEmails] = useState('')
  const [household, setHousehold] = useState(false)
  const emailsId = useId()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Suggestions, or search results while typing.
  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    const load = debounced.trim()
      ? api
          .search(debounced.trim(), 8, ac.signal)
          .then((r) => r.items.flatMap((h) => (h.type === 'title' ? [h.title] : [])))
      : api.titles({ sort: 'popular', limit: 8 }, ac.signal).then((r) => r.items)
    load.then(setResults).catch(() => undefined)
    return () => ac.abort()
  }, [open, debounced])

  useEffect(() => {
    if (!open || !initialTitle) return
    const ac = new AbortController()
    api
      .title(initialTitle, ac.signal)
      .then(setChosen)
      .catch(() => undefined)
    return () => ac.abort()
  }, [open, initialTitle])

  useEffect(() => {
    if (!open || people) return
    const ac = new AbortController()
    socialApi
      .partyPeople(ac.signal)
      .then((r) => setPeople(r.items))
      .catch(() => setPeople([]))
    return () => ac.abort()
  }, [open, people])

  const submit = async () => {
    if (!chosen) {
      setError('Choose a title.')
      return
    }
    const startsAt = when === 'now' ? null : new Date(at).toISOString()
    const emailList = emails
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean)
    if (emailList.some((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) {
      setError('Check the email addresses: one of them is not complete.')
      return
    }
    if (emailList.length > 10) {
      setError('Invite up to 10 email addresses at a time.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const party = await socialApi.createParty({
        title_id: chosen.id,
        starts_at: startsAt,
        people: invite,
        emails: emailList,
        household,
      })
      onCreated(party.id, party.status === 'live')
      if (party.status === 'live') router.push(`/parties/${party.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the party. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Start a party"
      description="Pick a title and a time. A private code is made for you; only people you invite or give it to can join."
      wide
    >
      {chosen ? (
        <div className="bg-surface-2 flex items-center gap-3 rounded-2xl p-3">
          <div className="w-14 shrink-0 overflow-hidden rounded-lg">
            <ArtImage
              seed={artSeed(chosen)}
              aspect="poster"
              sizes="56px"
              decorative
              className="h-auto w-full"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{chosen.title}</p>
            <p className="text-text-2 text-sm">
              {chosen.year} · {chosen.age_rating}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setChosen(null)}
            className="min-h-11 rounded-full px-4 text-sm font-semibold hover:bg-white/10"
          >
            Change
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor={searchId} className="text-sm font-semibold">
            What are you watching?
          </label>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search titles"
            className="bg-surface-2 border-border min-h-12 rounded-full border px-4"
          />
          <ul aria-label="Titles" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {results.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setChosen(t)}
                  className="focus-visible:outline-accent w-full overflow-hidden rounded-xl text-left hover:bg-white/5"
                >
                  <ArtImage
                    seed={artSeed(t)}
                    aspect="poster"
                    sizes="140px"
                    decorative
                    className="h-auto w-full"
                  />
                  <span className="block truncate px-1 py-1.5 text-sm font-medium">{t.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">When</legend>
        <div className="grid grid-cols-2 gap-2">
          {(['now', 'later'] as const).map((w) => (
            <label
              key={w}
              className={`flex min-h-12 cursor-pointer items-center justify-center rounded-full border px-4 font-semibold ${when === w ? 'border-accent bg-accent/15' : 'border-border'}`}
            >
              <input
                type="radio"
                name="when"
                value={w}
                checked={when === w}
                onChange={() => setWhen(w)}
                className="sr-only"
              />
              {w === 'now' ? 'Now' : 'Schedule'}
            </label>
          ))}
        </div>
        {when === 'later' && (
          <div className="mt-2 flex flex-col gap-1.5">
            <label htmlFor={whenId} className="text-text-2 text-sm">
              Start time
            </label>
            <input
              id={whenId}
              type="datetime-local"
              value={at}
              min={minAt}
              onChange={(e) => setAt(e.target.value)}
              className="bg-surface-2 border-border min-h-12 rounded-xl border px-3"
            />
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold">Invite friends</legend>
        {people === null ? (
          <div aria-busy="true" className="bg-surface-2 h-24 animate-pulse rounded-2xl" />
        ) : people.length === 0 ? (
          <p className="text-text-2 text-sm">
            People you’ve watched with show up here. Invite anyone else by email, or share the code.
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {people.map((p) => (
              <li key={p.id}>
                <label className="bg-surface-2 flex min-h-12 cursor-pointer items-center gap-2 rounded-full pr-3 pl-1.5">
                  <PersonAvatar person={p} size="xs" />
                  <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
                  <input
                    type="checkbox"
                    checked={invite.includes(p.id)}
                    onChange={(e) =>
                      setInvite((list) =>
                        e.target.checked ? [...list, p.id] : list.filter((x) => x !== p.id),
                      )
                    }
                    className="accent-accent size-5"
                  />
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="flex flex-col gap-1.5">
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
          placeholder="name@example.com, another@example.com"
          aria-describedby={`${emailsId}-hint`}
          className="bg-surface-2 border-border min-h-12 rounded-xl border px-3"
        />
        <p id={`${emailsId}-hint`} className="text-muted text-xs">
          Only people with an account who take invites get one. We don’t say who has an account.
        </p>
      </div>
      <label className="bg-surface-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl px-4">
        <input
          type="checkbox"
          checked={household}
          onChange={(e) => setHousehold(e.target.checked)}
          className="accent-accent size-5"
        />
        <span className="text-sm">
          Invite the other profiles on this account (the only way kids profiles can join)
        </span>
      </label>

      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => void submit()}
        disabled={busy}
        className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold disabled:opacity-60"
      >
        {busy ? 'Starting…' : when === 'now' ? 'Start the party' : 'Schedule the party'}
      </button>
    </Dialog>
  )
}

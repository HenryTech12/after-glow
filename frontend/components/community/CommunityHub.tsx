'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useId, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { AvatarStack, PersonAvatar } from '@/components/social/PersonAvatar'
import { SignInGate } from '@/components/social/SignInGate'
import { Dialog } from '@/components/ui/Dialog'
import { ApiError } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import { socialApi } from '@/lib/api/social'
import type { Group, Person } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'

type Tab = 'groups' | 'discover' | 'parties' | 'people'
const TABS: { id: Tab; label: string }[] = [
  { id: 'groups', label: 'Your groups' },
  { id: 'discover', label: 'Discover' },
  { id: 'parties', label: 'Watch parties' },
  { id: 'people', label: 'People' },
]

function GroupCard({ group }: { group: Group }) {
  return (
    <li>
      <Link
        href={`/groups/${group.id}`}
        aria-label={`${group.name}, ${group.visibility}, ${group.members_count} members`}
        className="bg-surface flex gap-3 rounded-2xl p-3 hover:bg-white/8"
      >
        <div className="w-16 shrink-0 overflow-hidden rounded-xl">
          <ArtImage
            seed={artSeed(group.cover)}
            aspect="poster"
            sizes="64px"
            decorative
            className="h-auto w-full"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="truncate font-semibold">{group.name}</p>
          <p className="text-text-2 line-clamp-2 text-sm">{group.description}</p>
          <div className="flex items-center gap-2">
            <AvatarStack people={group.members_preview} label={`${group.members_count} members`} />
            <span className="text-muted text-xs capitalize">
              {group.visibility}
              {group.role ? ` · ${group.role}` : ''}
            </span>
          </div>
        </div>
      </Link>
    </li>
  )
}

function useList<T>(load: (signal: AbortSignal) => Promise<T>, key: unknown) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    load(ac.signal)
      .then((d) => {
        setData(d)
        setError(false)
      })
      .catch(() => {
        if (!ac.signal.aborted) setError(true)
      })
    return () => ac.abort()
    // `load` is recreated each render; `key` names what it loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  return { data, error, retry: () => setAttempt((n) => n + 1), setData }
}

function Retry({ onRetry, what }: { onRetry: () => void; what: string }) {
  return (
    <div
      role="alert"
      className="bg-surface flex items-center justify-between gap-4 rounded-2xl p-4"
    >
      <p>{what} did not load.</p>
      <button
        type="button"
        onClick={onRetry}
        className="bg-accent min-h-11 rounded-full px-5 font-semibold"
      >
        Retry
      </button>
    </div>
  )
}

function GroupList({ scope, onCreate }: { scope: 'mine' | 'discover'; onCreate: () => void }) {
  const { data, error, retry } = useList((s) => communityApi.groups(scope, s), scope)
  if (error) return <Retry onRetry={retry} what="Groups" />
  if (!data) {
    return (
      <ul aria-busy="true" className="grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="bg-surface h-28 animate-pulse rounded-2xl" />
        ))}
      </ul>
    )
  }
  if (!data.items.length) {
    return (
      <div className="bg-surface flex flex-col items-start gap-3 rounded-2xl p-6">
        <p className="font-semibold">
          {scope === 'mine' ? 'You’re not in any groups yet' : 'You’ve joined every public group'}
        </p>
        <button
          type="button"
          onClick={onCreate}
          className="bg-accent min-h-11 rounded-full px-5 text-sm font-semibold"
        >
          Create a group
        </button>
      </div>
    )
  }
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {data.items.map((g) => (
        <GroupCard key={g.id} group={g} />
      ))}
    </ul>
  )
}

function PartiesTab() {
  const { data, error, retry } = useList((s) => socialApi.parties('live', s), 'live')
  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-2">
        Private rooms for you and your people: join by invite or with a code.
      </p>
      {error ? (
        <Retry onRetry={retry} what="Parties" />
      ) : data && data.items.length > 0 ? (
        <p className="font-semibold">
          {data.items.length} part{data.items.length === 1 ? 'y' : 'ies'} live now
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Link
          href="/parties"
          className="bg-accent inline-flex min-h-12 items-center rounded-full px-6 font-semibold"
        >
          Open watch parties
        </Link>
        <Link
          href="/parties?tab=invites"
          className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10"
        >
          Invites
        </Link>
      </div>
    </div>
  )
}

function PeopleTab() {
  const people = useList((s) => socialApi.people(s), 'people')
  const safety = useList((s) => communityApi.safety(s), 'safety')
  const [message, setMessage] = useState<string | null>(null)
  if (people.error || safety.error) {
    return (
      <Retry
        onRetry={() => {
          people.retry()
          safety.retry()
        }}
        what="People"
      />
    )
  }
  if (!people.data || !safety.data)
    return <div aria-busy="true" className="bg-surface h-64 animate-pulse rounded-2xl" />
  const blocked = new Set(safety.data.blocked.map((p) => p.id))
  const muted = new Set(safety.data.muted.map((p) => p.id))
  const act = async (fn: () => Promise<void>) => {
    setMessage(null)
    try {
      await fn()
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    }
  }
  const follow = (p: Person) =>
    act(async () => {
      const next = await socialApi.follow(p.id, !p.following)
      people.setData((d) => d && { items: d.items.map((x) => (x.id === p.id ? next : x)) })
    })
  const toggle = (p: Person, kind: 'block' | 'mute', on: boolean) =>
    act(async () => {
      safety.setData(await communityApi.setSafety(p.id, kind, on))
    })
  const small = 'min-h-11 rounded-full px-3 text-sm font-medium hover:bg-white/10'
  return (
    <div className="flex flex-col gap-3">
      <p className="text-text-2 text-sm">
        People you follow can be invited to your parties. Blocking hides their posts and invites;
        muting folds their posts.
      </p>
      {message && (
        <p role="alert" className="text-accent-text text-sm">
          {message}
        </p>
      )}
      <ul aria-label="People" className="flex flex-col gap-2">
        {people.data.items.map((p) => (
          <li key={p.id} className="bg-surface flex flex-wrap items-center gap-3 rounded-2xl p-3">
            <PersonAvatar person={p} size="sm" />
            <span className="flex-1 font-semibold">
              {p.name}
              {blocked.has(p.id) && (
                <span className="text-muted ml-2 text-xs font-normal">Blocked</span>
              )}
              {muted.has(p.id) && (
                <span className="text-muted ml-2 text-xs font-normal">Muted</span>
              )}
            </span>
            <button
              type="button"
              aria-pressed={p.following}
              onClick={() => void follow(p)}
              className={`min-h-11 rounded-full px-4 text-sm font-semibold ${p.following ? 'border-border border' : 'bg-text text-bg'}`}
            >
              {p.following ? 'Following' : 'Follow'}
            </button>
            <button
              type="button"
              onClick={() => void toggle(p, 'mute', !muted.has(p.id))}
              className={small}
            >
              {muted.has(p.id) ? `Unmute ${p.name}` : `Mute ${p.name}`}
            </button>
            <button
              type="button"
              onClick={() => void toggle(p, 'block', !blocked.has(p.id))}
              className={small}
            >
              {blocked.has(p.id) ? `Unblock ${p.name}` : `Block ${p.name}`}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CreateGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter()
  const nameId = useId()
  const descId = useId()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const g = await communityApi.create({ name, description, visibility })
      router.push(`/groups/${g.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The group was not created. Try again.')
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Create a group">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor={nameId} className="text-sm font-medium">
            Group name
          </label>
          <input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            required
            className="bg-surface-2 border-border min-h-11 rounded-xl border px-3"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={descId} className="text-sm font-medium">
            What’s it about? (optional)
          </label>
          <textarea
            id={descId}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={280}
            rows={2}
            className="bg-surface-2 border-border rounded-xl border px-3 py-2"
          />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Who can join</legend>
          {(
            [
              ['private', 'Private', 'Only people with the invite link'],
              ['public', 'Public', 'Anyone can find and join it'],
            ] as const
          ).map(([value, label, hint]) => (
            <label
              key={value}
              className="bg-surface-2 flex min-h-11 items-center gap-3 rounded-xl px-3 py-2"
            >
              <input
                type="radio"
                name="visibility"
                checked={visibility === value}
                onChange={() => setVisibility(value)}
                className="accent-accent size-5"
              />
              <span>
                <span className="block font-medium">{label}</span>
                <span className="text-text-2 block text-sm">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="bg-accent hover:bg-accent-hover min-h-12 rounded-full font-semibold disabled:opacity-50"
        >
          {busy ? 'Creating…' : 'Create group'}
        </button>
      </form>
    </Dialog>
  )
}

/** Community (spec 8.10): your groups, public groups, watch parties and the people you follow. */
export function CommunityHub() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const requested = params.get('tab') as Tab | null
  const tab: Tab = TABS.some((t) => t.id === requested) ? (requested as Tab) : 'groups'
  const [creating, setCreating] = useState(false)
  const select = useCallback(
    (id: Tab) => router.replace(`${pathname}?tab=${id}`, { scroll: false }),
    [pathname, router],
  )
  return (
    <div className="page-gutter mx-auto flex max-w-6xl flex-col gap-6 pt-(--nav-height) pb-16">
      <header className="flex flex-wrap items-end gap-4 pt-6">
        <div className="flex-1">
          <h1 className="font-display text-3xl font-extrabold md:text-4xl">Community</h1>
          <p className="text-text-2 max-w-2xl">
            Groups, debates and polls with people who love the same films.
          </p>
        </div>
      </header>
      <SignInGate
        next={`${pathname}?tab=${tab}`}
        title="Join the conversation"
        description="Groups, debates and watch parties are for accounts. Create a free account or sign in to join."
      >
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Community"
            className="-mx-1 flex flex-1 gap-1 overflow-x-auto px-1"
          >
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`ctab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls="community-panel"
                onClick={() => select(t.id)}
                className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${tab === t.id ? 'bg-text text-bg' : 'text-text-2 hover:text-text hover:bg-white/8'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold"
          >
            Create a group
          </button>
        </div>
        <div role="tabpanel" id="community-panel" aria-labelledby={`ctab-${tab}`}>
          {tab === 'groups' || tab === 'discover' ? (
            <GroupList
              scope={tab === 'groups' ? 'mine' : 'discover'}
              onCreate={() => setCreating(true)}
            />
          ) : tab === 'parties' ? (
            <PartiesTab />
          ) : (
            <PeopleTab />
          )}
        </div>
        <CreateGroupDialog open={creating} onClose={() => setCreating(false)} />
      </SignInGate>
    </div>
  )
}

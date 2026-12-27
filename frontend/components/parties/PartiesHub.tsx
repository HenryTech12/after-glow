'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, lazy, useCallback, useEffect, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { AvatarStack, PersonAvatar } from '@/components/social/PersonAvatar'
import { SignInGate } from '@/components/social/SignInGate'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { ApiError } from '@/lib/api/client'
import { type PartyTab, socialApi } from '@/lib/api/social'
import type { Party } from '@/lib/api/types'
import { BRAND_NAME } from '@/lib/brand'
import { artSeed } from '@/lib/catalogue'
import { countdown, elapsed, partyIcs, partyWhen } from '@/lib/party/format'

import { JoinWithCode } from './JoinWithCode'

// Code for one tab and one dialog, loaded when needed (D-052): the Hosting tab's 3D ticket and
// host controls (Framer Motion), and the Start a party dialog.
const loadHostingCard = () => import('./HostingCard')
const HostingCard = lazy(() => loadHostingCard().then((mod) => ({ default: mod.HostingCard })))
const StartPartyDialog = lazy(() =>
  import('./StartPartyDialog').then((mod) => ({ default: mod.StartPartyDialog })),
)

function ListLoading() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      {[0, 1].map((i) => (
        <div key={i} className="bg-surface h-40 animate-pulse rounded-3xl" />
      ))}
    </div>
  )
}

const TABS: { id: PartyTab; label: string }[] = [
  { id: 'invites', label: 'Invites' },
  { id: 'live', label: 'Live now' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'hosting', label: 'Hosting' },
  { id: 'past', label: 'Past' },
]

const EMPTY: Record<PartyTab, { title: string; description: string }> = {
  invites: {
    title: 'No invites right now',
    description: 'When a friend invites you, it shows here.',
  },
  live: {
    title: 'Nothing live right now',
    description: 'Parties you host, join or are invited to show here when they start.',
  },
  upcoming: { title: 'Nothing coming up', description: 'Accept an invite or schedule a party.' },
  hosting: {
    title: 'You’re not hosting',
    description: 'Start a party to get a code you can share.',
  },
  past: { title: 'No past parties yet', description: 'After a party you get a recap here.' },
}

function useTicker(ms: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

function downloadIcs(p: Party) {
  const ics = partyIcs({
    id: p.id,
    title: p.title.title,
    host: p.host.name,
    starts_at: p.starts_at,
    ends_at: p.ends_at,
    url: `${window.location.origin}/parties/${p.id}`,
  })
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${BRAND_NAME.toLowerCase()}-party-${p.title.slug}.ics`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function PartyCard({
  party,
  tab,
  now,
  onChange,
}: {
  party: Party
  tab: PartyTab
  now: number
  onChange: () => void
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      after?.()
      onChange()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const live = party.status === 'live'
  const people = [party.host, ...party.members]

  return (
    <article
      aria-label={`${party.title.title} with ${party.host.name}`}
      className="bg-surface flex gap-4 overflow-hidden rounded-3xl p-3 sm:p-4"
    >
      <div className="relative w-24 shrink-0 self-start overflow-hidden rounded-xl sm:w-28">
        <ArtImage
          seed={artSeed(party.title)}
          aspect="poster"
          sizes="112px"
          decorative
          className="h-auto w-full"
        />
        {live && (
          <span className="bg-live absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold uppercase">
            <span
              aria-hidden="true"
              className="size-1.5 animate-pulse rounded-full bg-white motion-reduce:animate-none"
            />
            Live
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <h3 className="font-display truncate text-lg font-bold">{party.title.title}</h3>
          <p className="text-text-2 flex items-center gap-2 text-sm">
            <PersonAvatar person={party.host} size="xs" />
            Hosted by {party.role === 'host' ? 'you' : party.host.name}
          </p>
        </div>
        <p className="text-sm font-medium" aria-live="off">
          {tab === 'past'
            ? partyWhen(party.starts_at, now)
            : live
              ? elapsed(party.starts_at, now)
              : `${partyWhen(party.starts_at, now)} · ${countdown(party.starts_at, now)}`}
        </p>
        {tab !== 'past' && <AvatarStack people={people} label={`${people.length} in the party`} />}
        {!party.eligible && <p className="text-gold-text text-sm">{party.ineligible_reason}</p>}
        {tab === 'past' && party.recap && (
          <div className="text-text-2 flex flex-col gap-1 text-sm">
            <p>
              {party.recap.attendees.length} watched ·{' '}
              {party.recap.top_reactions.map((r) => `${r.emoji} ${r.count}`).join('  ')}
            </p>
            {party.recap.highlights[0] && (
              <p className="truncate">
                “{party.recap.highlights[0].text}” — {party.recap.highlights[0].author.name}
              </p>
            )}
            <p>
              Peak moment at {Math.floor(party.recap.peak_moment_sec / 60)}:
              {String(party.recap.peak_moment_sec % 60).padStart(2, '0')}
            </p>
          </div>
        )}
        <div className="mt-auto flex flex-wrap gap-2">
          {party.role === 'invited' && (
            <>
              <button
                type="button"
                disabled={busy || !party.eligible}
                onClick={() =>
                  void run(
                    () => socialApi.accept(party.id),
                    () => live && router.push(`/parties/${party.id}`),
                  )
                }
                className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-50"
              >
                {party.request ? 'Accept' : 'Accept invite'}
              </button>
              {!live && !party.request && (
                <button
                  type="button"
                  aria-pressed={party.reminder}
                  disabled={busy}
                  onClick={() => void run(() => socialApi.remind(party.id, !party.reminder))}
                  className="border-border min-h-11 rounded-full border px-4 text-sm font-semibold"
                >
                  {party.reminder ? 'Reminder on' : 'Remind me'}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => socialApi.decline(party.id))}
                className="min-h-11 rounded-full px-4 text-sm font-medium hover:bg-white/8"
              >
                {party.request ? 'Ignore' : 'Decline'}
              </button>
            </>
          )}
          {(party.role === 'member' || party.role === 'host') && live && (
            <Link
              href={`/parties/${party.id}`}
              className="bg-accent hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-5 text-sm font-semibold"
            >
              Join
            </Link>
          )}
          {tab === 'upcoming' && (
            <>
              <button
                type="button"
                onClick={() => downloadIcs(party)}
                className="border-border min-h-11 rounded-full border px-4 text-sm font-semibold"
              >
                Add to calendar
              </button>
              <Link
                href={`/parties/${party.id}`}
                className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium hover:bg-white/8"
              >
                Details
              </Link>
            </>
          )}
          {tab === 'past' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const p = await socialApi.watchAgain(party.id)
                  router.push(`/parties/${p.id}`)
                })
              }
              className="bg-surface-2 min-h-11 rounded-full px-5 text-sm font-semibold"
            >
              Watch again together
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
      </div>
    </article>
  )
}

function PartyList({ tab, refreshKey }: { tab: PartyTab; refreshKey: number }) {
  const now = useTicker(30_000)
  const [state, setState] = useState<{ tab: PartyTab; items: Party[] } | 'error' | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    // The Hosting tab's code downloads alongside its list, not after it.
    if (tab === 'hosting') void loadHostingCard().catch(() => undefined)
  }, [tab])

  useEffect(() => {
    const ac = new AbortController()
    socialApi
      .parties(tab, ac.signal)
      .then((r) => setState({ tab, items: r.items }))
      .catch(() => {
        if (!ac.signal.aborted) setState('error')
      })
    return () => ac.abort()
    // `now` refreshes the list every 30 s, so parties move between tabs as they start.
  }, [tab, reload, refreshKey, now])

  const refresh = useCallback(() => setReload((n) => n + 1), [])

  if (state === 'error') {
    return <ErrorState title="We could not load your parties" onRetry={refresh} />
  }
  if (!state || state.tab !== tab) return <ListLoading />
  if (tab === 'invites') {
    const invites = state.items.filter((p) => !p.request)
    const requests = state.items.filter((p) => p.request)
    return (
      <div className="flex flex-col gap-8">
        {invites.length > 0 || requests.length === 0 ? (
          <PartyGrid items={invites} tab={tab} now={now} onChange={refresh} />
        ) : null}
        {requests.length > 0 && (
          <section aria-labelledby="party-requests" className="flex flex-col gap-3">
            <div>
              <h2 id="party-requests" className="font-display text-lg font-bold">
                Party requests
              </h2>
              <p className="text-text-2 text-sm">
                From people you don’t follow. Accept to join, or ignore: they aren’t told.{' '}
                <Link href="/settings#privacy" className="underline">
                  Privacy settings
                </Link>
              </p>
            </div>
            <PartyGrid items={requests} tab={tab} now={now} onChange={refresh} />
          </section>
        )}
      </div>
    )
  }
  if (state.items.length === 0) return <EmptyState {...EMPTY[tab]} />
  if (tab === 'hosting') {
    return (
      <Suspense fallback={<ListLoading />}>
        <div className="flex flex-col gap-8">
          {state.items.map((p) => (
            <HostingCard key={p.id} party={p} onChange={refresh} />
          ))}
        </div>
      </Suspense>
    )
  }
  return <PartyGrid items={state.items} tab={tab} now={now} onChange={refresh} />
}

function PartyGrid({
  items,
  tab,
  now,
  onChange,
}: {
  items: Party[]
  tab: PartyTab
  now: number
  onChange: () => void
}) {
  if (items.length === 0) return <EmptyState {...EMPTY[tab]} />
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {items.map((p) => (
        <PartyCard key={p.id} party={p} tab={tab} now={now} onChange={onChange} />
      ))}
    </div>
  )
}

/** Watch Parties hub (spec 8.9): private rooms, joined by accepting an invite or with a code. */
export function PartiesHub() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const requested = params.get('tab') as PartyTab | null
  const tab: PartyTab = TABS.some((t) => t.id === requested) ? (requested as PartyTab) : 'invites'
  const code = params.get('code') ?? ''
  const startTitle = params.get('start')
  const [starting, setStarting] = useState(startTitle !== null)
  const [refreshKey, setRefreshKey] = useState(0)

  const next = `${pathname}${params.size ? `?${params.toString()}` : ''}`
  const selectTab = (id: PartyTab) => {
    const q = new URLSearchParams(params)
    q.set('tab', id)
    q.delete('start')
    router.replace(`${pathname}?${q.toString()}`, { scroll: false })
  }

  return (
    <div className="page-gutter mx-auto flex max-w-6xl flex-col gap-6 pt-(--nav-height) pb-16">
      <header className="flex flex-col gap-2 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Watch parties</h1>
        <p className="text-text-2 max-w-2xl">
          Private rooms for you and your people. Everyone watches in sync from their own screen,
          with chat and reactions.
        </p>
      </header>
      <SignInGate
        next={next}
        title="Watch together with an account"
        description="Watch parties are private and for accounts only. Create a free account or sign in to host, accept invites or join with a code."
      >
        <section className="bg-surface flex flex-col gap-4 rounded-3xl p-4 sm:flex-row sm:items-end sm:p-5">
          <button
            type="button"
            onClick={() => setStarting(true)}
            className="bg-accent hover:bg-accent-hover min-h-12 shrink-0 rounded-full px-6 font-semibold"
          >
            Start a party
          </button>
          <div className="min-w-0 flex-1 sm:max-w-md">
            <JoinWithCode initialCode={code} />
          </div>
        </section>

        <div role="tablist" aria-label="Parties" className="-mx-1 flex gap-1 overflow-x-auto px-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="party-panel"
              onClick={() => selectTab(t.id)}
              className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${tab === t.id ? 'bg-text text-bg' : 'text-text-2 hover:text-text hover:bg-white/8'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="party-panel" aria-labelledby={`tab-${tab}`}>
          <PartyList tab={tab} refreshKey={refreshKey} />
        </div>

        {starting ? (
          <Suspense fallback={null}>
            <StartPartyDialog
              open={starting}
              initialTitle={startTitle}
              onClose={() => setStarting(false)}
              onCreated={(_, startsNow) => {
                setStarting(false)
                if (!startsNow) {
                  selectTab('hosting')
                  setRefreshKey((n) => n + 1)
                }
              }}
            />
          </Suspense>
        ) : null}
      </SignInGate>
    </div>
  )
}

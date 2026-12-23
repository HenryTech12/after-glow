'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { AvatarStack, PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { Party } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { countdown, elapsed } from '@/lib/party/format'

type Data = { live: Party[]; invite: Party | null }

let shared: Promise<Data> | null = null
/** One request for both Home sections. */
function load(): Promise<Data> {
  shared ??= socialApi.homeParties().finally(() => {
    setTimeout(() => {
      shared = null
    }, 5000)
  })
  return shared
}

function useHomeParties(): Data | null {
  const [data, setData] = useState<Data | null>(null)
  useEffect(() => {
    let live = true
    load()
      .then((d) => live && setData(d))
      .catch(() => live && setData({ live: [], invite: null }))
    return () => {
      live = false
    }
  }, [])
  return data
}

/** "Amaka invited you to Owambe Season, starts in 25 min" with Accept invite (spec 8.3). */
export function PartyInviteBanner() {
  const router = useRouter()
  const data = useHomeParties()
  const [error, setError] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const party = data?.invite
  if (!party || dismissed) return null

  const accept = async () => {
    try {
      const p = await socialApi.accept(party.id)
      router.push(p.status === 'live' ? `/parties/${p.id}` : '/parties?tab=upcoming')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    }
  }
  return (
    <section aria-label="Watch party invite" className="page-gutter py-2">
      <div className="bg-surface border-gold/30 flex flex-wrap items-center gap-4 rounded-3xl border p-3 sm:p-4">
        <div className="w-14 shrink-0 overflow-hidden rounded-xl">
          <ArtImage
            seed={artSeed(party.title)}
            aspect="poster"
            sizes="56px"
            decorative
            className="h-auto w-full"
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 font-semibold">
            <PersonAvatar person={party.host} size="xs" />
            {party.host.name} invited you to {party.title.title}
          </p>
          <p className="text-text-2 text-sm">
            {party.status === 'live' ? 'Live now' : countdown(party.starts_at)}
          </p>
          {error && (
            <p role="alert" className="text-accent-text text-sm">
              {error}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void accept()}
            disabled={!party.eligible}
            className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-50"
          >
            Accept invite
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="min-h-11 rounded-full px-4 text-sm font-medium hover:bg-white/8"
          >
            Later
          </button>
        </div>
      </div>
    </section>
  )
}

/** Your live parties (spec 8.3 "Live now"): only parties you host, joined or are invited to. */
export function LiveNowRow() {
  const data = useHomeParties()
  if (!data?.live.length) return null
  return (
    <section aria-labelledby="live-now-heading" className="flex flex-col gap-3 py-3">
      <div className="page-gutter flex items-center gap-3">
        <h2 id="live-now-heading" className="font-display text-xl font-semibold md:text-2xl">
          Live now
        </h2>
        <span
          aria-hidden="true"
          className="bg-live size-2 animate-pulse rounded-full motion-reduce:animate-none"
        />
        <Link
          href="/parties?tab=live"
          className="text-text-2 hover:text-text ml-auto inline-flex min-h-11 items-center text-sm"
        >
          All parties
        </Link>
      </div>
      <ul className="page-gutter flex gap-3 overflow-x-auto pb-2">
        {data.live.map((p) => (
          <li key={p.id} className="w-72 shrink-0">
            <Link
              href={`/parties/${p.id}`}
              className="bg-surface flex gap-3 rounded-2xl p-3 hover:bg-white/8"
            >
              <div className="relative w-16 shrink-0 overflow-hidden rounded-lg">
                <ArtImage
                  seed={artSeed(p.title)}
                  aspect="poster"
                  sizes="64px"
                  decorative
                  className="h-auto w-full"
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <p className="truncate font-semibold">{p.title.title}</p>
                <p className="text-text-2 text-sm">
                  {p.role === 'host' ? 'You’re hosting' : `With ${p.host.name}`} ·{' '}
                  {elapsed(p.starts_at)}
                </p>
                <AvatarStack
                  people={[p.host, ...p.members]}
                  label={`${p.members.length + 1} watching`}
                />
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

'use client'

import { useRouter } from 'next/navigation'
import { Suspense, lazy, useCallback, useEffect, useState } from 'react'

import { FormMessage, secondaryButton } from '@/components/auth/forms'
import { Icon } from '@/components/ui/Icon'
import { ApiError, api } from '@/lib/api/client'
import type { Profile } from '@/lib/api/types'
import { nextQuery, nextStep } from '@/lib/auth/redirect'
import { adoptSession, signOut, useSession } from '@/lib/session'

import { Avatar } from './Avatar'

const MAX_PROFILES = 5

export type Editing = { kind: 'new' } | { kind: 'edit'; profile: Profile } | null

// The add/edit form (React Hook Form and its validation) loads only when it opens (D-052).
const ProfileEditor = lazy(() => import('./ProfileEditor'))

function EditorLoading() {
  return (
    <div aria-busy="true" className="flex w-full max-w-md flex-col gap-4">
      <span className="bg-surface-2 h-10 w-2/3 animate-pulse self-center rounded-xl" />
      <span className="bg-surface-2 h-12 animate-pulse rounded-xl" />
      <span className="bg-surface-2 h-24 animate-pulse rounded-xl" />
    </div>
  )
}

export function ProfilesView({ next }: { next: string }) {
  const router = useRouter()
  const session = useSession()
  const [profiles, setProfiles] = useState<Profile[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [managing, setManaging] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const signedIn = session.status === 'ready' && session.info.user !== null

  const load = useCallback(() => {
    api
      .profiles()
      .then((r) => {
        setLoadError(false)
        setProfiles(r.items)
      })
      .catch(() => setLoadError(true))
  }, [])

  useEffect(() => {
    if (session.status !== 'ready') return
    if (!session.info.user) router.replace(`/login${nextQuery(`/profiles${nextQuery(next)}`)}`)
    else load()
  }, [session.status, session.info.user, router, next, load])

  const choose = async (profile: Profile) => {
    setChoosing(profile.id)
    setMessage(null)
    try {
      const info = await api.selectProfile(profile.id)
      await adoptSession(info)
      router.replace(nextStep(info, next))
    } catch (err) {
      setChoosing(null)
      setMessage(err instanceof ApiError ? err.message : 'We could not switch profiles. Try again.')
    }
  }

  const asGuest = async () => {
    try {
      await signOut()
    } finally {
      router.replace('/home')
    }
  }

  if (session.status === 'error' || loadError) {
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="font-display text-3xl font-semibold">Who’s watching?</h1>
        <p className="text-text-2">We could not load your profiles.</p>
        <button
          type="button"
          onClick={() => {
            session.retry()
            load()
          }}
          className="bg-accent min-h-11 rounded-full px-6 font-semibold"
        >
          Retry
        </button>
      </div>
    )
  }

  if (!signedIn || profiles === null) {
    return (
      <div className="flex flex-col items-center gap-6 py-16" aria-busy="true">
        <h1 className="font-display text-3xl font-semibold">Who’s watching?</h1>
        <div className="flex gap-6">
          {[0, 1, 2].map((i) => (
            <span key={i} className="bg-surface-2 size-24 animate-pulse rounded-2xl sm:size-28" />
          ))}
        </div>
      </div>
    )
  }

  if (editing) {
    return (
      <Suspense fallback={<EditorLoading />}>
        <ProfileEditor
          editing={editing}
          canDelete={profiles.length > 1}
          onCancel={() => setEditing(null)}
          onDone={() => {
            setEditing(null)
            load()
          }}
        />
      </Suspense>
    )
  }

  return (
    <div className="flex w-full max-w-3xl flex-col items-center text-center">
      <h1 className="font-display text-4xl font-semibold sm:text-5xl">
        {managing ? 'Manage profiles' : 'Who’s watching?'}
      </h1>
      {message && (
        <div className="mt-6 w-full max-w-md">
          <FormMessage>{message}</FormMessage>
        </div>
      )}
      <ul className="mt-10 flex flex-wrap justify-center gap-6 sm:gap-8">
        {profiles.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={choosing !== null}
              aria-busy={choosing === p.id || undefined}
              onClick={() => (managing ? setEditing({ kind: 'edit', profile: p }) : void choose(p))}
              aria-label={
                managing ? `Edit ${p.name}` : `${p.name}${p.kids ? ', kids profile' : ''}`
              }
              className="group focus-visible:outline-text flex flex-col items-center gap-3 rounded-2xl p-1 outline-offset-4 disabled:opacity-60"
            >
              <span className="relative transition-transform duration-(--dur-fast) group-hover:scale-105">
                <Avatar profile={p} />
                {managing && (
                  <span className="bg-bg/60 absolute inset-0 flex items-center justify-center rounded-2xl">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="size-8"
                      aria-hidden="true"
                    >
                      <path d="M4 20h4L19 9l-4-4L4 16z" />
                      <path d="m13.5 6.5 4 4" />
                    </svg>
                  </span>
                )}
              </span>
              <span className="text-text-2 group-hover:text-text font-medium">{p.name}</span>
              {p.kids && (
                <span className="border-gold/60 text-gold-text -mt-2 rounded-full border px-2 text-xs font-semibold">
                  Kids
                </span>
              )}
            </button>
          </li>
        ))}
        {profiles.length < MAX_PROFILES && (
          <li>
            <button
              type="button"
              onClick={() => setEditing({ kind: 'new' })}
              className="group flex flex-col items-center gap-3 rounded-2xl p-1"
            >
              <span className="border-border-strong text-text-2 group-hover:text-text flex size-24 items-center justify-center rounded-2xl border-2 border-dashed sm:size-28">
                <Icon name="plus" className="size-10" />
              </span>
              <span className="text-text-2 group-hover:text-text font-medium">Add profile</span>
            </button>
          </li>
        )}
      </ul>
      <div className="mt-12 flex w-full max-w-xs flex-col gap-3">
        <button
          type="button"
          onClick={() => setManaging((m) => !m)}
          aria-pressed={managing}
          className={secondaryButton}
        >
          {managing ? 'Done' : 'Manage profiles'}
        </button>
        {!managing && (
          <button
            type="button"
            onClick={() => void asGuest()}
            className="text-text-2 hover:text-text min-h-11 text-sm font-medium underline-offset-4 hover:underline"
          >
            Continue as guest
          </button>
        )}
      </div>
      {!managing && (
        <p className="text-muted mt-2 max-w-xs text-xs">
          Signs this device out. Your profiles, list and progress stay in your account.
        </p>
      )}
    </div>
  )
}

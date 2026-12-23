'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'

import {
  Field,
  FormMessage,
  SubmitButton,
  applyApiError,
  secondaryButton,
} from '@/components/auth/forms'
import { Icon } from '@/components/ui/Icon'
import { ApiError, api } from '@/lib/api/client'
import { AVATARS, type AvatarKey, type Profile } from '@/lib/api/types'
import { nextQuery, nextStep } from '@/lib/auth/redirect'
import { profileSchema } from '@/lib/auth/schemas'
import { adoptSession, profileInitial, refreshSession, signOut, useSession } from '@/lib/session'

const MAX_PROFILES = 5
const AVATAR_NAMES: Record<AvatarKey, string> = {
  ember: 'Cinema red',
  gold: 'Champagne',
  ivory: 'Ivory',
  sea: 'Deep sea',
  leaf: 'Leaf',
  night: 'Night blue',
}

export function Avatar({
  profile,
  size = 'lg',
}: {
  profile: Pick<Profile, 'name' | 'avatar'>
  size?: 'lg' | 'sm'
}) {
  return (
    <span
      aria-hidden="true"
      className={`avatar-${profile.avatar} inline-flex shrink-0 items-center justify-center rounded-2xl font-bold ${
        size === 'lg' ? 'font-display size-24 text-4xl sm:size-28' : 'size-10 text-lg'
      }`}
    >
      {profileInitial(profile)}
    </span>
  )
}

type Editing = { kind: 'new' } | { kind: 'edit'; profile: Profile } | null

function ProfileEditor({
  editing,
  canDelete,
  onDone,
  onCancel,
}: {
  editing: Exclude<Editing, null>
  canDelete: boolean
  onDone: () => void
  onCancel: () => void
}) {
  const current = editing.kind === 'edit' ? editing.profile : null
  const [avatar, setAvatar] = useState<AvatarKey>(current?.avatar ?? 'gold')
  const [kids, setKids] = useState(current?.kids ?? false)
  const [message, setMessage] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const kidsId = useId()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    defaultValues: { name: current?.name ?? '' },
  })

  const onSubmit = handleSubmit(async ({ name }) => {
    setMessage(null)
    try {
      if (current) await api.updateProfile(current.id, { name, avatar, kids })
      else await api.createProfile({ name, avatar, kids })
      await refreshSession().catch(() => undefined)
      onDone()
    } catch (err) {
      setMessage(applyApiError(err, setError, ['name']))
    }
  })

  const remove = async () => {
    if (!current) return
    setDeleting(true)
    setMessage(null)
    try {
      await api.deleteProfile(current.id)
      await refreshSession().catch(() => undefined)
      onDone()
    } catch (err) {
      setDeleting(false)
      setMessage(err instanceof ApiError ? err.message : 'We could not delete it. Try again.')
    }
  }

  return (
    <div className="bg-surface border-border mx-auto w-full max-w-md rounded-3xl border p-6 sm:p-8">
      <h2 className="font-display text-2xl font-semibold">
        {current ? `Edit ${current.name}` : 'Add a profile'}
      </h2>
      <form noValidate onSubmit={onSubmit} className="mt-6 flex flex-col gap-5">
        {message && <FormMessage>{message}</FormMessage>}
        <Field label="Name" autoComplete="off" error={errors.name?.message} {...register('name')} />
        <fieldset>
          <legend className="text-text-2 text-sm font-medium">Avatar colour</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {AVATARS.map((key) => (
              <label key={key} className="relative cursor-pointer">
                <input
                  type="radio"
                  name="avatar"
                  value={key}
                  checked={avatar === key}
                  onChange={() => setAvatar(key)}
                  className="peer sr-only"
                />
                <span
                  className={`avatar-${key} peer-checked:ring-text peer-focus-visible:ring-text-2 flex size-12 items-center justify-center rounded-xl ring-offset-2 ring-offset-(--surface) peer-checked:ring-2 peer-focus-visible:ring-2`}
                >
                  {avatar === key && <Icon name="check" className="size-5" />}
                </span>
                <span className="sr-only">{AVATAR_NAMES[key]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex items-start gap-3">
          <input
            id={kidsId}
            type="checkbox"
            checked={kids}
            onChange={(e) => setKids(e.target.checked)}
            className="accent-accent mt-1 size-5 shrink-0"
          />
          <label htmlFor={kidsId} className="text-text">
            <span className="font-semibold">Kids profile</span>
            <span className="text-text-2 block text-sm">
              Only titles rated 10+ and under play on this profile.
            </span>
          </label>
        </div>
        <div className="flex flex-col gap-3">
          <SubmitButton busy={isSubmitting}>{current ? 'Save' : 'Add profile'}</SubmitButton>
          <button type="button" onClick={onCancel} className={secondaryButton}>
            Cancel
          </button>
        </div>
      </form>
      {current && canDelete && (
        <div className="border-border mt-6 border-t pt-6">
          {confirmDelete ? (
            <div role="group" aria-label="Confirm deletion" className="flex flex-col gap-3">
              <p className="text-text-2 text-sm">
                Delete {current.name}? Its watchlist and progress are deleted too.
              </p>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void remove()}
                className="bg-accent text-text min-h-12 rounded-full px-6 font-semibold disabled:opacity-70"
              >
                Delete {current.name}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className={secondaryButton}
              >
                Keep it
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="text-accent-text min-h-11 text-sm font-semibold underline-offset-4 hover:underline"
            >
              Delete profile
            </button>
          )}
        </div>
      )}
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
      <ProfileEditor
        editing={editing}
        canDelete={profiles.length > 1}
        onCancel={() => setEditing(null)}
        onDone={() => {
          setEditing(null)
          load()
        }}
      />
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

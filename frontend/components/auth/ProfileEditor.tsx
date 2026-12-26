'use client'

import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import type * as z from 'zod/mini'

import {
  Field,
  FormMessage,
  SubmitButton,
  applyApiError,
  secondaryButton,
} from '@/components/auth/forms'
import { Icon } from '@/components/ui/Icon'
import { ApiError, api } from '@/lib/api/client'
import { AVATARS, type AvatarKey } from '@/lib/api/types'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { profileSchema } from '@/lib/auth/schemas'
import { refreshSession } from '@/lib/session'

import type { Editing } from './ProfilesView'

// Add or edit a profile (spec 8.1, Who's watching?). Loaded only when the form opens (D-052).

const profileResolver = lazyResolver<z.infer<typeof profileSchema>>((mod) => mod.profile)
const AVATAR_NAMES: Record<AvatarKey, string> = {
  ember: 'Cinema red',
  gold: 'Champagne',
  ivory: 'Ivory',
  sea: 'Deep sea',
  leaf: 'Leaf',
  night: 'Night blue',
}

export default function ProfileEditor({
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
  // Movie Circles follow the kind of profile (off for kids) until set here (D-077).
  const [circles, setCircles] = useState<boolean | null>(null)
  const circlesOn = circles ?? (current && current.kids === kids ? current.circles : !kids)
  const circlesId = useId()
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
    resolver: profileResolver,
    defaultValues: { name: current?.name ?? '' },
  })

  const onSubmit = handleSubmit(async ({ name }) => {
    setMessage(null)
    try {
      const choice = circles === null ? {} : { circles }
      if (current) await api.updateProfile(current.id, { name, avatar, kids, ...choice })
      else await api.createProfile({ name, avatar, kids, ...choice })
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
            onChange={(e) => {
              setKids(e.target.checked)
              setCircles(null)
            }}
            className="accent-accent mt-1 size-5 shrink-0"
          />
          <label htmlFor={kidsId} className="text-text">
            <span className="font-semibold">Kids profile</span>
            <span className="text-text-2 block text-sm">
              Only titles rated 10+ and under play on this profile.
            </span>
          </label>
        </div>
        <div className="flex items-start gap-3">
          <input
            id={circlesId}
            type="checkbox"
            checked={circlesOn}
            onChange={(e) => setCircles(e.target.checked)}
            className="accent-accent mt-1 size-5 shrink-0"
          />
          <label htmlFor={circlesId} className="text-text">
            <span className="font-semibold">Movie Circles</span>
            <span className="text-text-2 block text-sm">
              Read and join the conversation while watching. Off by default on kids profiles.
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

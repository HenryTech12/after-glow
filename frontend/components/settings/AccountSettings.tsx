'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import type * as z from 'zod/mini'

import {
  Field,
  FormMessage,
  SubmitButton,
  applyApiError,
  secondaryButton,
} from '@/components/auth/forms'
import { ApiError, api } from '@/lib/api/client'
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  type AccountSettings,
  type DeviceSession,
  type NotificationCategory,
  type NotificationChannel,
  type User,
} from '@/lib/api/types'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { changePasswordSchema, deleteAccountSchema } from '@/lib/auth/schemas'
import { DELETED_EMAIL_KEY } from '@/components/auth/RestoreAccount'
import { signOut } from '@/lib/session'

import { Choice, SaveStatus, Section, Toggle } from './controls'

const BlockedPeople = lazy(() => import('./BlockedPeople'))

function BlockedSection() {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="text-text min-h-11 self-start text-sm font-semibold underline-offset-4 hover:underline"
      >
        People you blocked in Movie Circles
      </button>
      {open && (
        <Suspense fallback={<p className="text-text-2 text-sm">Loading…</p>}>
          <BlockedPeople />
        </Suspense>
      )}
    </div>
  )
}

const CATEGORY_LABELS: Record<NotificationCategory, { label: string; description: string }> = {
  party_invites: {
    label: 'Watch party invites',
    description: 'When someone invites you to a party.',
  },
  party_reminders: {
    label: 'Party reminders',
    description: '10 minutes before a party, and when it goes live.',
  },
  new_episodes: {
    label: 'New on your list',
    description: 'New episodes and releases for titles on your list.',
  },
  replies_mentions: {
    label: 'Replies and mentions',
    description: 'In circles, groups and parties.',
  },
  requests: {
    label: 'Films you asked for',
    description: 'When a film you requested arrives.',
  },
  studio: {
    label: 'Submitting films',
    description: 'What the Studio decides about your application and your titles.',
  },
  weekly_picks: { label: 'Picked for you', description: 'A weekly email with picks. Email only.' },
}
const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  in_app: 'In app',
  push: 'Push',
  email: 'Email',
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

/** Loads the account settings and saves each change shortly after it is made. */
function useAccountSettings() {
  const [settings, setSettings] = useState<AccountSettings | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [save, setSave] = useState<SaveState>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef<AccountSettings | null>(null)

  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => {
    setLoadError(false)
    setAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    let live = true
    api
      .settings()
      .then((s) => {
        if (!live) return
        latest.current = s
        setSettings(s)
      })
      .catch(() => live && setLoadError(true))
    return () => {
      live = false
    }
  }, [attempt])

  useEffect(() => () => clearTimeout(timer.current), [])

  const flush = useCallback(() => {
    const next = latest.current
    if (!next) return
    setSave('saving')
    api
      .putSettings(next)
      .then((saved) => {
        // Only adopt the answer if nothing changed meanwhile.
        if (latest.current === next) {
          latest.current = saved
          setSettings(saved)
        }
        setSave('saved')
      })
      .catch(() => setSave('error'))
  }, [])

  const update = useCallback(
    (fn: (s: AccountSettings) => AccountSettings) => {
      const base = latest.current
      if (!base) return
      const next = fn(base)
      latest.current = next
      setSettings(next)
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, 400)
    },
    [flush],
  )

  return { settings, loadError, load, update, save, retry: flush }
}

function pushSupport(): 'granted' | 'denied' | 'default' | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return Notification.permission
}

export function NotificationsAndPrivacy() {
  const { settings, loadError, load, update, save, retry } = useAccountSettings()
  const [push, setPush] = useState(pushSupport)
  const browserZone =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'Africa/Lagos'

  if (loadError) {
    return (
      <Section id="notifications" title="Notifications">
        <FormMessage>We could not load your settings.</FormMessage>
        <button type="button" onClick={load} className={`${secondaryButton} sm:w-auto`}>
          Retry
        </button>
      </Section>
    )
  }
  if (!settings) {
    return (
      <Section id="notifications" title="Notifications">
        <div aria-busy="true" className="bg-surface-2 h-64 animate-pulse rounded-2xl" />
      </Section>
    )
  }

  const setChannel = (cat: NotificationCategory, ch: NotificationChannel, value: boolean) => {
    update((s) => ({
      ...s,
      notifications: { ...s.notifications, [cat]: { ...s.notifications[cat], [ch]: value } },
    }))
    if (ch === 'push' && value && push === 'default') {
      void Notification.requestPermission().then((p) => setPush(p))
    }
  }

  const quiet = settings.quiet_hours
  return (
    <>
      <Section
        id="notifications"
        title="Notifications"
        description="Choose what reaches you, and where. Account emails (sign-in, password, verification) are always sent."
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] border-separate border-spacing-y-1 text-left">
            <caption className="sr-only">Notifications by type and channel</caption>
            <thead>
              <tr className="text-text-2 text-sm">
                <th scope="col" className="py-2 font-medium">
                  Type
                </th>
                {NOTIFICATION_CHANNELS.map((ch) => (
                  <th key={ch} scope="col" className="w-20 py-2 text-center font-medium">
                    {CHANNEL_LABELS[ch]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {NOTIFICATION_CATEGORIES.map((cat) => (
                <tr key={cat} className="bg-surface/60">
                  <th scope="row" className="rounded-l-xl py-3 pr-3 pl-3 font-normal">
                    <span className="font-medium">{CATEGORY_LABELS[cat].label}</span>
                    <span className="text-text-2 block text-sm">
                      {CATEGORY_LABELS[cat].description}
                    </span>
                  </th>
                  {NOTIFICATION_CHANNELS.map((ch, i) => {
                    const emailOnly = cat === 'weekly_picks' && ch !== 'email'
                    return (
                      <td
                        key={ch}
                        className={`text-center ${i === NOTIFICATION_CHANNELS.length - 1 ? 'rounded-r-xl' : ''}`}
                      >
                        {emailOnly ? (
                          <span className="text-muted" aria-label="Not available">
                            –
                          </span>
                        ) : (
                          <input
                            type="checkbox"
                            checked={settings.notifications[cat][ch]}
                            onChange={(e) => setChannel(cat, ch, e.target.checked)}
                            aria-label={`${CATEGORY_LABELS[cat].label}: ${CHANNEL_LABELS[ch]}`}
                            className="accent-accent size-5 cursor-pointer"
                          />
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(push === 'denied' || push === 'unsupported') && (
          <p className="text-text-2 text-sm">
            {push === 'denied'
              ? 'Push notifications are blocked in this browser’s settings. You’ll still get them in the app.'
              : 'This browser does not support push notifications. You’ll still get them in the app.'}
          </p>
        )}
        <div className="bg-surface/60 flex flex-col gap-4 rounded-2xl p-4">
          <Toggle
            label="Quiet hours"
            description="No push or email in these hours. In-app notifications wait for you."
            checked={quiet.enabled}
            onChange={(v) =>
              update((s) => ({
                ...s,
                quiet_hours: {
                  ...s.quiet_hours,
                  enabled: v,
                  // First time on: use this device's time zone.
                  timezone: v && !s.quiet_hours.enabled ? browserZone : s.quiet_hours.timezone,
                },
              }))
            }
          />
          {quiet.enabled && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="text-text-2 font-medium">From</span>
                <input
                  type="time"
                  value={quiet.start}
                  onChange={(e) =>
                    e.target.value &&
                    update((s) => ({
                      ...s,
                      quiet_hours: { ...s.quiet_hours, start: e.target.value },
                    }))
                  }
                  className="bg-surface-2 border-border text-text min-h-12 rounded-xl border px-3"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="text-text-2 font-medium">Until</span>
                <input
                  type="time"
                  value={quiet.end}
                  onChange={(e) =>
                    e.target.value &&
                    update((s) => ({
                      ...s,
                      quiet_hours: { ...s.quiet_hours, end: e.target.value },
                    }))
                  }
                  className="bg-surface-2 border-border text-text min-h-12 rounded-xl border px-3"
                />
              </label>
              <p className="text-text-2 self-end pb-3 text-sm">Time zone: {quiet.timezone}</p>
            </div>
          )}
        </div>
        <SaveStatus state={save} onRetry={retry} />
      </Section>

      <Section
        id="privacy"
        title="Privacy"
        description="Your viewing history is private unless you choose otherwise."
      >
        <Choice
          legend="How you appear in Movie Circles"
          value={settings.privacy.circle_mode}
          onChange={(v) => update((s) => ({ ...s, privacy: { ...s.privacy, circle_mode: v } }))}
          options={[
            {
              value: 'private',
              label: 'Private',
              description: 'Only you see your comments: notes at the moment you wrote them.',
            },
            {
              value: 'anonymous',
              label: 'Anonymous',
              description: 'Post without your name or profile picture.',
            },
            { value: 'public', label: 'Public', description: 'Post with your profile name.' },
          ]}
        />
        <BlockedSection />
        <Choice
          legend="Who can invite you to watch parties"
          value={settings.privacy.who_can_invite}
          onChange={(v) => update((s) => ({ ...s, privacy: { ...s.privacy, who_can_invite: v } }))}
          options={[
            { value: 'everyone', label: 'Anyone with an account' },
            { value: 'following', label: 'People you follow' },
            {
              value: 'nobody',
              label: 'Nobody',
              description: 'You can still join with a party code.',
            },
          ]}
        />
        {settings.privacy.who_can_invite === 'following' && (
          <Toggle
            label="Party requests"
            description="Invites from people you don’t follow wait on the Invites tab, with no email. Turn this off to drop them."
            checked={settings.privacy.party_requests}
            onChange={(v) =>
              update((s) => ({ ...s, privacy: { ...s.privacy, party_requests: v } }))
            }
          />
        )}
        <Choice
          legend="Who can see what you watch"
          value={settings.privacy.history_visibility}
          onChange={(v) =>
            update((s) => ({ ...s, privacy: { ...s.privacy, history_visibility: v } }))
          }
          options={[
            { value: 'only_me', label: 'Only you' },
            { value: 'following', label: 'People you follow' },
          ]}
        />
        <SaveStatus state={save} onRetry={retry} />
      </Section>
    </>
  )
}

const passwordResolver = lazyResolver<z.infer<typeof changePasswordSchema>>(
  (mod) => mod.changePassword,
)
const deleteResolver = lazyResolver<z.infer<typeof deleteAccountSchema>>((mod) => mod.deleteAccount)

function ChangePassword({ user }: { user: User }) {
  const [done, setDone] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof changePasswordSchema>>({
    resolver: passwordResolver,
    defaultValues: { current: '', password: '' },
  })
  if (!user.providers.includes('password')) {
    return (
      <p className="text-text-2 text-sm">
        You sign in with Google.{' '}
        <Link href="/forgot" className="text-text font-semibold underline underline-offset-4">
          Set a password
        </Link>{' '}
        to sign in with your email too.
      </p>
    )
  }
  const onSubmit = handleSubmit(async ({ current, password }) => {
    setMessage(null)
    setDone(false)
    try {
      await api.changePassword(current, password)
      reset()
      setDone(true)
    } catch (err) {
      setMessage(applyApiError(err, setError, ['current', 'password']))
    }
  })
  return (
    <form noValidate onSubmit={onSubmit} className="flex max-w-md flex-col gap-4">
      <h3 className="font-semibold">Change password</h3>
      {message && <FormMessage>{message}</FormMessage>}
      {done && <FormMessage tone="ok">Password changed.</FormMessage>}
      <Field
        label="Current password"
        type="password"
        autoComplete="current-password"
        error={errors.current?.message}
        {...register('current')}
      />
      <Field
        label="New password"
        type="password"
        autoComplete="new-password"
        hint="At least 8 characters, with letters and a number."
        error={errors.password?.message}
        {...register('password')}
      />
      <div className="sm:w-56">
        <SubmitButton busy={isSubmitting}>Change password</SubmitButton>
      </div>
    </form>
  )
}

function DeleteAccount({ user }: { user: User }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const needsPassword = user.providers.includes('password')
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof deleteAccountSchema>>({
    resolver: deleteResolver,
    defaultValues: { email: '', password: '' },
  })
  const onSubmit = handleSubmit(async ({ email, password }) => {
    setMessage(null)
    try {
      const { delete_after } = await api.deleteAccount(email, password)
      // Signed out everywhere until the account is kept or erased: clear this device back to a
      // guest.
      const sync = await import('@/lib/account-sync')
      sync.clearDeviceLibrary()
      await signOut().catch(() => undefined)
      // For the mock's preview inbox on the next page only (this tab, never sent anywhere).
      sessionStorage.setItem(DELETED_EMAIL_KEY, user.email)
      router.replace(`/restore?scheduled=${encodeURIComponent(delete_after)}`)
    } catch (err) {
      setMessage(applyApiError(err, setError, ['email', 'password']))
    }
  })
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-accent-text min-h-11 self-start font-semibold underline-offset-4 hover:underline"
      >
        Delete account
      </button>
    )
  }
  return (
    <form
      noValidate
      onSubmit={onSubmit}
      aria-label="Delete account"
      className="border-accent/50 bg-accent/5 flex max-w-md flex-col gap-4 rounded-2xl border p-4"
    >
      <h3 className="font-semibold">Delete your account</h3>
      <p className="text-text-2 text-sm">
        Your account, every profile, lists, progress and settings are deleted 7 days from now. Until
        then, the link we email you keeps the account; after that it cannot be undone. Download your
        data first if you want a copy.
      </p>
      {message && <FormMessage>{message}</FormMessage>}
      <Field
        label={`Type ${user.email} to confirm`}
        type="email"
        autoComplete="off"
        error={errors.email?.message}
        {...register('email')}
      />
      {needsPassword && (
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...register('password')}
        />
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="submit"
          disabled={isSubmitting}
          className="bg-accent text-text min-h-12 rounded-full px-6 font-semibold disabled:opacity-70"
        >
          Delete account for good
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className={`${secondaryButton} sm:w-auto`}
        >
          Keep my account
        </button>
      </div>
    </form>
  )
}

export function AccountSection({ user }: { user: User }) {
  const router = useRouter()
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null)
  const [busy, setBusy] = useState<'export' | 'everywhere' | 'signout' | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api
      .sessions()
      .then((r) => live && setSessions(r.items))
      .catch(() => live && setSessions([]))
    return () => {
      live = false
    }
  }, [])

  const download = async () => {
    setBusy('export')
    setMessage(null)
    try {
      const data = await api.exportData()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `afterglow-data-${data.exported_at.slice(0, 10)}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      setMessage(
        err instanceof ApiError ? err.message : 'We could not prepare your data. Try again.',
      )
    } finally {
      setBusy(null)
    }
  }

  const leave = async (everywhere: boolean) => {
    setBusy(everywhere ? 'everywhere' : 'signout')
    try {
      if (everywhere) await api.signOutEverywhere()
      await signOut()
      router.replace('/home')
    } catch {
      setBusy(null)
      setMessage('We could not sign you out. Try again.')
    }
  }

  return (
    <Section id="account" title="Account">
      {message && <FormMessage>{message}</FormMessage>}
      <div>
        <p className="text-text-2 text-sm">Email</p>
        <p className="font-medium">
          {user.email}{' '}
          {user.email_verified ? (
            <span className="text-text-2 text-sm">· Verified</span>
          ) : (
            <Link href="/verify" className="text-accent-text text-sm font-semibold underline">
              Verify your email
            </Link>
          )}
        </p>
      </div>
      <ChangePassword user={user} />
      <div>
        <h3 className="font-semibold">Signed-in devices</h3>
        {sessions === null ? (
          <div aria-busy="true" className="bg-surface-2 mt-2 h-14 animate-pulse rounded-xl" />
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {sessions.map((s) => (
              <li key={s.id} className="bg-surface/60 rounded-xl p-3">
                <p className="font-medium">
                  {s.label}{' '}
                  {s.current && <span className="text-text-2 text-sm">· This device</span>}
                </p>
                <p className="text-text-2 text-sm">
                  Signed in{' '}
                  {new Date(s.created_at).toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void leave(false)}
          className={`${secondaryButton} sm:w-auto`}
        >
          Sign out (switch to guest view)
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void leave(true)}
          className={`${secondaryButton} sm:w-auto`}
        >
          Sign out everywhere
        </button>
        <button
          type="button"
          disabled={busy !== null}
          aria-busy={busy === 'export' || undefined}
          onClick={() => void download()}
          className={`${secondaryButton} sm:w-auto`}
        >
          {busy === 'export' ? 'Preparing…' : 'Download your data'}
        </button>
      </div>
      <DeleteAccount user={user} />
    </Section>
  )
}

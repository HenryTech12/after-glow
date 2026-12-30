'use client'

import Link from 'next/link'
import { Suspense, lazy } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { Avatar } from '@/components/auth/Avatar'
import { useSession } from '@/lib/session'

import { FEATURES } from '@/lib/features'

import { LanguageAccessibilitySection, PlaybackSection, SubtitlesSection } from './DeviceSettings'

// The account sections carry the forms (React Hook Form, Zod), so they load only for a
// signed-in viewer, after the page (D-040).
const AccountSection = lazy(() =>
  import('./AccountSettings').then((m) => ({ default: m.AccountSection })),
)
// Membership (P2): Premium, premiere tickets and payments.
const ConnectedApps = lazy(() =>
  import('@/components/food/ConnectedApps').then((m) => ({ default: m.ConnectedApps })),
)
const MembershipSection = lazy(() =>
  import('@/components/billing/MembershipSection').then((m) => ({
    default: m.MembershipSection,
  })),
)
const NotificationsAndPrivacy = lazy(() =>
  import('./AccountSettings').then((m) => ({ default: m.NotificationsAndPrivacy })),
)

function SectionPlaceholder({ title }: { title: string }) {
  return (
    <section aria-busy="true" className="border-border border-t pt-8">
      <h2 className="font-display text-2xl font-semibold">{title}</h2>
      <div className="bg-surface-2 mt-5 h-48 animate-pulse rounded-2xl" />
    </section>
  )
}

const SIGNED_IN_SECTIONS = [
  ['account', 'Account'],
  ['membership', 'Membership'],
  ['playback', 'Playback and data'],
  ['subtitles', 'Subtitles'],
  ['notifications', 'Notifications'],
  ['privacy', 'Privacy'],
  ...(FEATURES.food ? ([['connected-apps', 'Connected apps']] as const) : []),
  ['accessibility', 'Language and accessibility'],
] as const
const GUEST_SECTIONS = [
  ['playback', 'Playback and data'],
  ['subtitles', 'Subtitles'],
  ['accessibility', 'Language and accessibility'],
] as const

/** Profile and settings (spec 8.15). Guests get this device's settings and a way in. */
export function SettingsView() {
  const { status, info, retry } = useSession()
  const user = info.user
  const sections = user ? SIGNED_IN_SECTIONS : GUEST_SECTIONS

  return (
    <div className="page-gutter mx-auto flex max-w-3xl flex-col gap-8 pt-(--nav-height) pb-16">
      <header className="flex flex-col gap-4 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Profile and settings</h1>
        {status === 'loading' ? (
          <div aria-busy="true" className="bg-surface-2 h-20 animate-pulse rounded-2xl" />
        ) : status === 'error' ? (
          <div
            role="alert"
            className="bg-surface flex items-center justify-between rounded-2xl p-4"
          >
            <p>We could not check your account.</p>
            <button
              type="button"
              onClick={retry}
              className="bg-accent min-h-11 rounded-full px-5 font-semibold"
            >
              Retry
            </button>
          </div>
        ) : user && info.profile ? (
          <div className="bg-surface flex flex-wrap items-center gap-4 rounded-2xl p-4">
            <Avatar profile={info.profile} size="sm" />
            <div className="mr-auto">
              <p className="font-semibold">{info.profile.name}</p>
              <p className="text-text-2 text-sm">
                {info.profile.kids ? 'Kids profile · ' : ''}
                {user.display_name}’s account
              </p>
            </div>
            <Link href="/profiles?next=%2Fsettings" className={`${secondaryButton} w-auto px-5`}>
              Switch or manage profiles
            </Link>
          </div>
        ) : user ? (
          <Link href="/profiles?next=%2Fsettings" className={`${primaryButton} sm:w-auto`}>
            Choose a profile
          </Link>
        ) : (
          <div className="bg-surface rounded-2xl p-5">
            <p className="font-semibold">You’re browsing as a guest</p>
            <p className="text-text-2 mt-1 text-sm">
              These settings apply to this device. Sign in to manage your account, notifications and
              privacy, and to keep your list and progress on every device.
            </p>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row">
              <Link href="/signup?next=%2Fsettings" className={`${primaryButton} sm:w-auto`}>
                Create free account
              </Link>
              <Link href="/login?next=%2Fsettings" className={`${secondaryButton} sm:w-auto`}>
                Sign in
              </Link>
            </div>
          </div>
        )}
        {status === 'ready' && (
          <nav aria-label="Settings sections">
            <ul className="flex flex-wrap gap-2">
              {sections.map(([id, label]) => (
                <li key={id}>
                  <a
                    href={`#${id}`}
                    className="border-border text-text-2 hover:text-text inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium hover:bg-white/6"
                  >
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </header>

      {status === 'ready' && (
        <>
          {user && (
            <Suspense fallback={<SectionPlaceholder title="Account" />}>
              <AccountSection user={user} />
            </Suspense>
          )}
          {user && (
            <Suspense fallback={<SectionPlaceholder title="Membership" />}>
              <MembershipSection />
            </Suspense>
          )}
          <PlaybackSection />
          <SubtitlesSection />
          {user && (
            <Suspense fallback={<SectionPlaceholder title="Notifications" />}>
              <NotificationsAndPrivacy />
            </Suspense>
          )}
          {user && FEATURES.food && (
            <Suspense fallback={<SectionPlaceholder title="Connected apps" />}>
              <ConnectedApps />
            </Suspense>
          )}
          <LanguageAccessibilitySection />
        </>
      )}
    </div>
  )
}

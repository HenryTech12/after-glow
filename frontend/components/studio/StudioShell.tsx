'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { type ReactNode, useState } from 'react'

import { SignInGate } from '@/components/social/SignInGate'
import { Wordmark } from '@/components/ui/Wordmark'
import { AUTH_LIVE } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import type { StudioRole } from '@/lib/api/types'
import { FEATURES } from '@/lib/features'
import { useSession } from '@/lib/session'

import {
  btn,
  can,
  errorText,
  isStaff,
  LoadError,
  Loading,
  primary,
  RolesContext,
  useLoad,
} from './kit'
import { BackupCodesPanel, MfaGate } from './MfaGate'

const NAV: { href: string; label: string; need: StudioRole[] | null }[] = [
  ...(FEATURES.studioInsights ? [{ href: '/studio', label: 'Overview', need: null }] : []),
  { href: '/studio/dashboard', label: 'Dashboard', need: ['creator', 'editor', 'moderator'] },
  { href: '/studio/titles', label: 'Titles', need: null },
  { href: '/studio/processing', label: 'Processing', need: ['editor', 'creator'] },
  { href: '/studio/collections', label: 'Collections', need: ['editor'] },
  { href: '/studio/requests', label: 'Requests', need: ['editor', 'moderator'] },
  { href: '/studio/applications', label: 'Applications', need: ['editor'] },
  { href: '/studio/payments', label: 'Payments', need: ['editor'] },
  { href: '/studio/payouts', label: 'Payouts', need: ['creator'] },
  { href: '/studio/ads', label: 'Ads', need: ['editor'] },
  { href: '/studio/protection', label: 'Protection', need: ['creator', 'editor', 'moderator'] },
  { href: '/studio/moderation', label: 'Moderation', need: ['moderator'] },
  { href: '/studio/users', label: 'Users and roles', need: ['admin'] },
  ...(FEATURES.studioInsights
    ? [{ href: '/studio/audit', label: 'Audit log', need: ['admin'] as StudioRole[] }]
    : []),
  { href: '/studio/health', label: 'System health', need: ['admin'] },
]

function NoAccess({ onGranted }: { onGranted: (roles: StudioRole[]) => void }) {
  const [error, setError] = useState<string | null>(null)
  const grant = async (role: 'admin' | 'creator') => {
    try {
      onGranted((await studioApi.previewRole(role)).roles)
    } catch (err) {
      setError(errorText(err))
    }
  }
  return (
    <div className="bg-surface mx-auto mt-10 flex max-w-xl flex-col gap-4 rounded-3xl p-6">
      <h1 className="font-display text-2xl font-extrabold">Studio is for staff and creators</h1>
      <p className="text-text-2">
        Your account has no Studio role. Made a film?{' '}
        <Link href="/submit" className="text-text underline">
          Submit your film
        </Link>{' '}
        to apply.
      </p>
      {!AUTH_LIVE && (
        <>
          <p className="text-text-2 text-sm">
            This is the preview build: you can give this account a role to explore Studio. The real
            service grants roles only through an admin, with two-step sign-in for staff.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void grant('admin')} className={primary}>
              Preview as admin
            </button>
            <button type="button" onClick={() => void grant('creator')} className={btn}>
              Preview as creator
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
      <Link href="/home" className="text-text-2 text-sm underline">
        Back to watching
      </Link>
    </div>
  )
}

function Inner({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const { info } = useSession()
  const me = useLoad(() => studioApi.me(), info.user?.id ?? '')
  if (me.error) return <LoadError message={me.error} onRetry={me.reload} />
  if (!me.data) return <Loading label="Loading Studio" />
  const roles = me.data.roles
  if (!roles.length) return <NoAccess onGranted={(r) => me.set({ roles: r })} />
  // The live API refuses staff requests without a recent two-step check (spec 13).
  if (isStaff(roles) && me.data.mfa_fresh === false)
    return <MfaGate enabled={me.data.mfa_enabled === true} onDone={me.reload} />
  const items = NAV.filter((n) => !n.need || can(roles, ...n.need))
  return (
    <RolesContext.Provider value={roles}>
      <div className="flex flex-col gap-6 md:flex-row">
        <nav aria-label="Studio" className="md:w-52 md:shrink-0">
          <ul className="flex gap-1 overflow-x-auto pb-1 md:flex-col md:overflow-visible">
            {items.map((n) => {
              const active =
                n.href === '/studio' ? pathname === n.href : pathname.startsWith(n.href)
              return (
                <li key={n.href} className="shrink-0">
                  <Link
                    href={n.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-11 items-center rounded-xl px-3 text-sm font-medium ${active ? 'bg-accent/20 text-text' : 'text-text-2 hover:bg-white/5'}`}
                  >
                    {n.label === 'Titles' &&
                    !can(roles, 'editor', 'moderator') &&
                    roles.includes('creator')
                      ? 'Submissions'
                      : n.label}
                  </Link>
                </li>
              )
            })}
          </ul>
          <p className="text-text-2 mt-3 hidden px-3 text-xs md:block">
            Signed in as {roles.join(', ')}
          </p>
          {me.data.mfa_enabled && (
            <div className="mt-3">
              <BackupCodesPanel left={me.data.mfa_backup_codes_left ?? 0} onChanged={me.reload} />
            </div>
          )}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-6">{children}</div>
      </div>
    </RolesContext.Provider>
  )
}

/** Studio's frame (spec 8.16): staff and creators only; the API checks every request. */
export function StudioShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  return (
    <div className="min-h-dvh">
      <header className="border-border flex h-14 items-center justify-between border-b px-4 md:px-6">
        <div className="flex items-center gap-3">
          <Wordmark href="/studio" />
          <span className="text-gold-text text-sm font-semibold tracking-wide uppercase">
            Studio
          </span>
        </div>
        <Link href="/home" className="text-text-2 hover:text-text text-sm">
          Back to watching
        </Link>
      </header>
      <main id="main" className="mx-auto max-w-7xl px-4 py-6 md:px-6">
        <SignInGate
          next={pathname}
          title="Sign in to Studio"
          description="Studio is for staff and creators. Sign in with your account."
        >
          <Inner>{children}</Inner>
        </SignInGate>
      </main>
    </div>
  )
}

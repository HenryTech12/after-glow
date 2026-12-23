'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'

import { primaryButton, secondaryButton } from '@/components/auth/forms'
import { nextQuery } from '@/lib/auth/redirect'
import { useSession } from '@/lib/session'

/**
 * Renders its children for a signed-in viewer with a profile; otherwise the way in, returning
 * here afterwards. The API enforces the same rule; this only spares a request.
 */
export function SignInGate({
  next,
  title,
  description,
  children,
}: {
  next: string
  title: string
  description: string
  children: ReactNode
}) {
  const { status, info, retry } = useSession()
  if (status === 'loading') {
    return <div aria-busy="true" className="bg-surface-2 mt-6 h-64 animate-pulse rounded-3xl" />
  }
  if (status === 'error') {
    return (
      <div
        role="alert"
        className="bg-surface mt-6 flex items-center justify-between gap-4 rounded-2xl p-4"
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
    )
  }
  if (!info.user) {
    return (
      <section className="bg-surface mt-6 rounded-3xl p-6 sm:p-8">
        <span className="orb-dot mb-6 block size-12" aria-hidden="true" />
        <h2 className="font-display text-2xl font-bold">{title}</h2>
        <p className="text-text-2 mt-2 max-w-lg">{description}</p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Link href={`/signup${nextQuery(next)}`} className={`${primaryButton} sm:w-auto`}>
            Create free account
          </Link>
          <Link href={`/login${nextQuery(next)}`} className={`${secondaryButton} sm:w-auto`}>
            Sign in
          </Link>
        </div>
      </section>
    )
  }
  if (!info.profile) {
    return (
      <section className="bg-surface mt-6 rounded-3xl p-6">
        <h2 className="font-display text-2xl font-bold">Who’s watching?</h2>
        <p className="text-text-2 mt-2">Choose a profile first.</p>
        <Link href={`/profiles${nextQuery(next)}`} className={`${primaryButton} mt-5 sm:w-auto`}>
          Choose a profile
        </Link>
      </section>
    )
  }
  return <>{children}</>
}

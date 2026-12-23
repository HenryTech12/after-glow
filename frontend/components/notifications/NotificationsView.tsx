'use client'

import Link from 'next/link'

import { SignInGate } from '@/components/social/SignInGate'

import { NotificationList } from './NotificationList'

/** Notification centre (spec 8.14). Choosing what arrives, and where, lives in Settings. */
export function NotificationsView() {
  return (
    <div className="page-gutter mx-auto flex max-w-2xl flex-col gap-4 pt-(--nav-height) pb-16">
      <header className="flex flex-wrap items-end justify-between gap-3 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Notifications</h1>
        <Link
          href="/settings#notifications"
          className="text-text-2 hover:text-text inline-flex min-h-11 items-center text-sm font-semibold"
        >
          Notification settings
        </Link>
      </header>
      <SignInGate
        next="/notifications"
        title="Notifications are for accounts"
        description="Sign in to get watch party invites, reminders, new episodes on your list, and replies."
      >
        <NotificationList />
      </SignInGate>
    </div>
  )
}

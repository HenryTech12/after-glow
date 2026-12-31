// Increment 12 on the mock (D-142 to D-146): grouped group-post notices, the notification centre
// (nothing read on open, mark one by opening it, mark all), the push settings (no permission
// asked before a click, the iPhone Home Screen hint), the email preference centre and its
// one-step unsubscribe, the email status banner, "This wasn't me" and the Studio email card.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EmailPreferences } from '@/components/email/EmailPreferences'
import { NotMe } from '@/components/email/NotMe'
import { NotificationList } from '@/components/notifications/NotificationList'
import EmailStatusBanner from '@/components/settings/EmailStatusBanner'
import PushSettings from '@/components/settings/PushSettings'
import EmailQueueCard from '@/components/studio/EmailQueueCard'
import { api, apiGet, apiRequest } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import { notifyApi } from '@/lib/api/notify'
import { socialApi } from '@/lib/api/social'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetCommunity } from '@/mocks/data/community'
import { resetNotify } from '@/mocks/data/notify'
import { resetSocial } from '@/mocks/data/social'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const PASSWORD = 'films4ever'

async function expectCode(p: Promise<unknown>, code: string, status?: number) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject(status ? { code, status } : { code })
}

async function signUp(email: string, name: string) {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
}
async function signIn(email: string) {
  await api.logout().catch(() => undefined)
  await api.login({ email, password: PASSWORD })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
}

/** Owner Olu, members Bayo and Chi in a private group; returns its id. */
async function groupOfThree(): Promise<string> {
  await signUp('olu@example.com', 'Olu')
  const g = await communityApi.create({
    name: 'Lagos Movie Club',
    description: '',
    visibility: 'private',
  })
  const [, token] = g.invite_path!.split('/').pop()!.split('.')
  await signUp('bayo@example.com', 'Bayo')
  await communityApi.join(g.id, token)
  await signUp('chi@example.com', 'Chi')
  await communityApi.join(g.id, token)
  return g.id
}

beforeEach(() => {
  resetAccounts()
  resetSocial()
  resetCommunity()
  resetNotify()
  resetStudio()
  localStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('grouped group-post notices', () => {
  it('counts posts per group in one notice, skips the author, and reads it on opening the group', async () => {
    const g = await groupOfThree()
    await signIn('olu@example.com')
    await communityApi.post(g, { kind: 'message', text: 'Who is in for Friday?', spoiler: false })
    await signIn('chi@example.com')
    await communityApi.post(g, { kind: 'message', text: 'Me!', spoiler: false })

    // The author is not told about their own post.
    const chi = (await socialApi.notifications()).items.filter((n) => n.kind === 'group_posts')
    expect(chi.map((n) => n.count)).toEqual([1])

    await signIn('bayo@example.com')
    const notes = await socialApi.notifications()
    const grouped = notes.items.filter((n) => n.kind === 'group_posts')
    expect(grouped).toHaveLength(1)
    expect(grouped[0]).toMatchObject({
      title: '2 new posts in Lagos Movie Club',
      body: 'Chi: Me!',
      count: 2,
      read: false,
      href: `/groups/${g}`,
    })
    expect((await socialApi.unread()).unread).toBe(notes.unread)

    await communityApi.posts(g)
    const after = await socialApi.notifications()
    expect(after.items.find((n) => n.kind === 'group_posts')?.read).toBe(true)
  })

  it('hides spoilers in the preview', async () => {
    const g = await groupOfThree()
    await signIn('olu@example.com')
    await communityApi.post(g, { kind: 'message', text: 'The twist is…', spoiler: true })
    await signIn('bayo@example.com')
    const n = (await socialApi.notifications()).items.find((x) => x.kind === 'group_posts')
    expect(n?.body).toBe('Olu: Spoiler hidden')
  })
})

describe('the notification centre', () => {
  it('reads nothing on open, reads one notice when it is opened, and marks all as read', async () => {
    const g = await groupOfThree()
    await signIn('olu@example.com')
    await communityApi.post(g, { kind: 'message', text: 'Friday?', spoiler: false })
    await signIn('bayo@example.com')
    // Bayo also has the preview's seeded notices (party invites and the like).
    const before = (await socialApi.unread()).unread
    expect(before).toBeGreaterThan(1)

    const onUnread = vi.fn()
    const first = render(<NotificationList onUnread={onUnread} />)
    await screen.findByText('1 new post in Lagos Movie Club')
    expect(screen.getByText(`${before} unread`)).toBeTruthy()
    // Opening the list read nothing.
    expect((await socialApi.unread()).unread).toBe(before)
    fireEvent.click(screen.getByText('1 new post in Lagos Movie Club'))
    await waitFor(async () => expect((await socialApi.unread()).unread).toBe(before - 1))
    expect(onUnread).toHaveBeenLastCalledWith(before - 1)
    first.unmount()

    // A post after reading starts the count again at 1; "Mark all as read" clears everything.
    await signIn('chi@example.com')
    await communityApi.post(g, { kind: 'message', text: 'Me!', spoiler: false })
    await signIn('bayo@example.com')
    render(<NotificationList />)
    await screen.findByText('1 new post in Lagos Movie Club')
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }))
    await screen.findByText('All read')
    expect((await socialApi.unread()).unread).toBe(0)
  })
})

describe('web push settings', () => {
  it('asks for no permission until the button is pressed', async () => {
    await signUp('ada@example.com', 'Ada')
    const requestPermission = vi.fn(() => Promise.resolve('default' as NotificationPermission))
    vi.stubGlobal(
      'Notification',
      Object.assign(function Notification() {}, {
        permission: 'default',
        requestPermission,
      }),
    )
    vi.stubGlobal('PushManager', function PushManager() {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: () => Promise.resolve(undefined) },
    })
    render(<PushSettings />)
    const button = await screen.findByRole('button', { name: 'Turn on push in this browser' })
    expect(requestPermission).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1))
    await screen.findByRole('alert')
  })

  it('tells iPhone users to add Afterglow to the Home Screen first', async () => {
    await signUp('ada@example.com', 'Ada')
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
    )
    render(<PushSettings />)
    const hint = await screen.findByTestId('ios-push-hint')
    expect(hint.textContent).toContain('Add to Home Screen')
    expect(screen.queryByRole('button', { name: /Turn on push/ })).toBeNull()
    vi.restoreAllMocks()
  })

  it('keeps a list of subscribed browsers, at most ten, and checks the subscription', async () => {
    await signUp('ada@example.com', 'Ada')
    const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }
    for (let i = 0; i < 12; i++) {
      await notifyApi.subscribe({
        endpoint: `https://fcm.googleapis.com/fcm/send/e${i}`,
        keys,
        data_saver_ok: false,
      })
    }
    const { items } = await notifyApi.pushSubscriptions('https://fcm.googleapis.com/fcm/send/e11')
    expect(items).toHaveLength(10)
    expect(items.filter((s) => s.this_browser)).toHaveLength(1)
    const again = await notifyApi.subscribe({
      endpoint: 'https://fcm.googleapis.com/fcm/send/e11',
      keys,
      data_saver_ok: true,
    })
    expect(again.items.find((s) => s.this_browser)?.data_saver_ok).toBe(true)
    await expectCode(
      notifyApi.subscribe({ endpoint: 'http://insecure.example/x', keys, data_saver_ok: false }),
      'PUSH_SUBSCRIPTION_INVALID',
      422,
    )
    const left = await notifyApi.removeSubscription(items[0]!.id)
    expect(left.items).toHaveLength(9)
  })
})

describe('the email preference centre', () => {
  const link = (scope: string) =>
    apiGet<{ token: string }>('/dev/email-link', { scope }).then((r) => r.token)

  it('works signed out with the email’s link, and unsubscribes in one step', async () => {
    await signUp('ada@example.com', 'Ada')
    const token = await link('digest')
    await api.logout()

    render(<EmailPreferences token={token} confirmUnsubscribe />)
    await screen.findByText(/We’ll stop sending all Afterglow emails except account emails/)
    expect(screen.getByText(/a•••@example.com/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }))
    await screen.findByText(/You’re unsubscribed from all Afterglow emails/)
    const prefs = await notifyApi.emailPrefs(token)
    expect(Object.values(prefs.email).every((v) => !v)).toBe(true)
  })

  it('changes one category, and refuses a bad link or an unknown category', async () => {
    await signUp('ada@example.com', 'Ada')
    const token = await link('party_invites')
    const saved = await notifyApi.saveEmailPrefs(token, { weekly_picks: true })
    expect(saved.email.weekly_picks).toBe(true)
    expect((await api.settings()).notifications.weekly_picks.email).toBe(true)
    await expectCode(notifyApi.saveEmailPrefs(token, { nope: true }), 'VALIDATION_ERROR', 422)
    await expectCode(notifyApi.emailPrefs('forged'), 'TOKEN_INVALID', 400)
    const off = await notifyApi.unsubscribeAll(token)
    expect(off.unsubscribed).toEqual(['party_invites'])
    expect((await api.settings()).notifications.party_invites.email).toBe(false)
    expect((await api.settings()).notifications.weekly_picks.email).toBe(true)
  })
})

describe('email status, "This wasn’t me" and the Studio card', () => {
  it('shows nothing while mail is delivered, and offers to resume after a spam report', async () => {
    await signUp('ada@example.com', 'Ada')
    const { container } = render(<EmailStatusBanner />)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.textContent).toBe('')

    await apiRequest('/dev/email-suppress', { method: 'POST', body: { reason: 'spam' } })
    render(<EmailStatusBanner />)
    await screen.findByText('We’ve stopped emailing ada@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Start sending email again' }))
    await waitFor(() => expect(screen.queryByTestId('email-status')).toBeNull())
    expect((await notifyApi.emailStatus()).state).toBe('delivering')

    await apiRequest('/dev/email-suppress', { method: 'POST', body: { reason: 'hard_bounce' } })
    await expectCode(notifyApi.resumeEmail(), 'EMAIL_ADDRESS_UNDELIVERABLE', 409)
  })

  it('signs out everywhere only when the button is pressed', async () => {
    await signUp('ada@example.com', 'Ada')
    const { token } = await apiGet<{ token: string }>('/dev/not-me-link')
    render(<NotMe token={token} />)
    await screen.findByRole('button', { name: 'Sign me out everywhere' })
    expect((await api.session()).user).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign me out everywhere' }))
    await screen.findByText('You’re signed out everywhere')
    await expectCode(api.profiles(), 'UNAUTHENTICATED', 401)
  })

  it('shows today’s email against the cap to admins only', async () => {
    await signUp('ada@example.com', 'Ada')
    await expectCode(notifyApi.studioEmail(), 'STUDIO_FORBIDDEN', 403)
    await studioApi.previewRole('admin')
    render(<EmailQueueCard />)
    await screen.findByText('Email today')
    expect(screen.getByRole('meter', { name: 'Emails sent today' })).toBeTruthy()
    expect(screen.getByText(/Getting close/)).toBeTruthy()
  })
})

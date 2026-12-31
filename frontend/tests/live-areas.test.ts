// Phase B mixed mode (D-065): NEXT_PUBLIC_API_LIVE_AREAS=auth sends account requests to the live
// API (with its CSRF token) while the rest stays on the mock, which adopts the live identity.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const LIVE = 'http://api.test'

type Call = { url: string; method: string; headers: Headers; credentials: RequestCredentials }

function liveServer(user: boolean) {
  const calls: Call[] = []
  const signedIn = {
    user: {
      id: 'usr-live',
      email: 'ada@example.com',
      display_name: 'Ada',
      email_verified: true,
      providers: ['password'],
      created_at: '2026-12-01T00:00:00Z',
    },
    profile: {
      id: 'pro-live',
      name: 'Ada',
      avatar: 'ember',
      kids: false,
      max_age: null,
      data_mode: 'auto',
      preferences: { genres: [], countries: [], languages: [] },
      onboarded: true,
      circles: true,
    },
    profiles_count: 1,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init)
    calls.push({
      url: req.url,
      method: req.method,
      headers: req.headers,
      credentials: req.credentials,
    })
    const path = new URL(req.url).pathname
    const headers = { 'content-type': 'application/json', 'x-csrf-token': 'tok-1' }
    if (path === '/api/v1/auth/session') {
      return new Response(
        JSON.stringify(user ? signedIn : { user: null, profile: null, profiles_count: 0 }),
        { status: 200, headers: user ? headers : { 'content-type': 'application/json' } },
      )
    }
    if (path === '/api/v1/studio/me') {
      return new Response(
        JSON.stringify({ roles: ['admin'], mfa_enabled: true, mfa_fresh: true }),
        {
          headers,
        },
      )
    }
    if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
    if (path === '/api/v1/me/watchlist') {
      return new Response(JSON.stringify({ watchlist: [], progress: [] }), { headers })
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

async function client(areas: string) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_API_MODE', '')
  vi.stubEnv('NEXT_PUBLIC_API_URL', LIVE)
  vi.stubEnv('NEXT_PUBLIC_API_LIVE_AREAS', areas)
  return import('@/lib/api/client')
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('live areas', () => {
  it('maps account paths to the auth area and nothing else', async () => {
    const c = await client('auth')
    for (const p of [
      '/auth/login',
      '/auth/session',
      '/profiles',
      '/profiles/abc/select',
      '/me/library',
      '/me/watchlist',
      '/me/progress/t1',
      '/me/merge-guest',
      '/me/settings',
      '/me/export',
      '/me',
      '/studio/me',
      '/studio/users/u1/roles',
    ]) {
      expect(c.areaOf(p), p).toBe('auth')
    }
    expect(c.areaOf('/meh')).toBeNull()
    // Community's, not the account area's (Increment 11).
    for (const p of ['/me/safety', '/titles/t1/reviews']) {
      expect(c.areaOf(p), p).toBe('community')
    }
    expect(c.AUTH_LIVE).toBe(true)
    expect(c.isLive('/home')).toBe(false)
  })

  it('maps catalogue paths to the catalogue area, leaving reviews and uploads on the mock', async () => {
    const c = await client('auth,catalogue')
    for (const p of [
      '/home',
      '/catalogue/facets',
      '/catalogue/scope',
      '/titles',
      '/titles?kind=movie&cursor=abc',
      '/titles/okada-kings',
      '/titles/okada-kings/similar',
      '/search?q=omo',
      '/search/popular',
      '/people/ngozi-eze/titles',
      '/studio/titles',
      '/studio/titles/t1',
      '/studio/titles/t1/rights',
      '/studio/titles/t1/status',
      '/studio/collections',
      '/studio/collections/col_hero',
      '/studio/collections/col_hero/move',
      '/studio/licences/expiring?days=30',
    ]) {
      expect(c.areaOf(p), p).toBe('catalogue')
    }
    for (const p of [
      '/titles/t1/reviews',
      '/titles/t1/my-review',
      '/titles/t1/rating',
      '/titles/t1/review',
      '/people',
      '/people/p1/follow',
      '/studio/titles/t1/subtitles',
      '/studio/uploads',
      '/studio/jobs',
      '/studio/overview',
      '/studio/audit',
      '/homepage',
    ]) {
      expect(c.areaOf(p), p).not.toBe('catalogue')
    }
    expect(c.CATALOGUE_LIVE).toBe(true)
    expect(c.isLive('/titles/t1')).toBe(true)
    expect(c.isLive('/titles/t1/reviews')).toBe(false)
    // Uploads stay on the mock until their own area is switched on.
    expect(c.isLive('/studio/uploads')).toBe(false)
  })

  it('maps Studio uploads and jobs to the uploads area (Increment 6)', async () => {
    const c = await client('auth,catalogue,uploads')
    for (const p of [
      '/studio/uploads',
      '/studio/uploads/upl_1',
      '/studio/uploads/upl_1/parts',
      '/studio/uploads/upl_1/complete',
      '/studio/jobs',
      '/studio/jobs/job_1/retry',
    ]) {
      expect(c.areaOf(p), p).toBe('uploads')
      expect(c.isLive(p), p).toBe(true)
    }
    for (const p of ['/studio/uploads/upl_1/other', '/studio/jobs/job_1', '/studio/audit']) {
      expect(c.areaOf(p), p).not.toBe('uploads')
    }
  })

  it('maps Studio subtitles to their own area (Increment 7b)', async () => {
    const c = await client('auth,catalogue,uploads,subtitles')
    for (const p of [
      '/studio/titles/t1/subtitles',
      '/studio/titles/t1/subtitles/sub_1',
      '/studio/titles/t1/subtitles/sub_1/approve',
      '/studio/titles/t1/subtitles/sub_1/withdraw',
      '/studio/titles/t1/subtitles/sub_1/retry',
    ]) {
      expect(c.areaOf(p), p).toBe('subtitles')
      expect(c.isLive(p), p).toBe(true)
    }
    for (const p of ['/studio/titles/t1/subtitles/sub_1/other', '/studio/titles/t1/rights']) {
      expect(c.areaOf(p), p).not.toBe('subtitles')
    }
    // Off until switched on, like every area.
    const without = await client('auth,catalogue,uploads')
    expect(without.isLive('/studio/titles/t1/subtitles')).toBe(false)
  })

  it('maps Movie Circles and their moderation to the circles area (Increment 9)', async () => {
    const c = await client('auth,catalogue,circles')
    for (const p of [
      '/circles/t1',
      '/circles/t1/comments',
      '/circles/t1/reactions',
      '/circles/t1/events',
      '/circles/comments/cc_1/like',
      '/circles/comments/cc_1/report',
      '/circles/comments/cc_1/block-author',
      '/circles/comments/cc_1',
      '/me/blocks',
      '/me/blocks/b_1',
      '/studio/moderation/comments',
      '/studio/moderation/comments/cc_1',
      '/studio/moderation/bans',
      '/studio/moderation/bans/bn_1',
    ]) {
      expect(c.areaOf(p), p).toBe('circles')
      expect(c.isLive(p), p).toBe(true)
    }
    // Community reports stay on the mock until Increment 11.
    for (const p of ['/studio/moderation', '/studio/moderation/rep_1', '/circles/t1/other']) {
      expect(c.areaOf(p), p).not.toBe('circles')
    }
    expect((await client('auth,catalogue')).isLive('/circles/t1')).toBe(false)
  })

  it('maps watch parties and the notification bell to the parties area (Increment 10)', async () => {
    const c = await client('auth,catalogue,parties')
    for (const p of [
      '/parties',
      '/parties/people',
      '/parties/join',
      '/parties/pt_1',
      '/parties/pt_1/accept',
      '/parties/pt_1/messages',
      '/parties/pt_1/messages/pm_1/report',
      '/parties/pt_1/call/token',
      '/parties/pt_1/call/camera',
      '/notifications',
      '/notifications/read-all',
    ]) {
      expect(c.areaOf(p), p).toBe('parties')
      expect(c.isLive(p), p).toBe(true)
    }
    for (const p of ['/partiesx', '/me/notifications', '/groups/g1/parties']) {
      expect(c.areaOf(p), p).not.toBe('parties')
    }
    expect((await client('auth,catalogue')).isLive('/parties')).toBe(false)
  })

  it('maps push, the email links and the Studio email card to notifications (Increment 12)', async () => {
    const c = await client('auth,parties,notifications')
    for (const p of [
      '/push/config',
      '/push/subscriptions',
      '/push/subscriptions/ps_1',
      '/email/preferences',
      '/email/unsubscribe',
      '/me/email-status',
      '/me/email-status/resume',
      '/studio/email',
    ]) {
      expect(c.areaOf(p), p).toBe('notifications')
      expect(c.isLive(p), p).toBe(true)
    }
    // The bell stays with parties, where it went live; "This wasn't me" is the auth area's;
    // Brevo's webhook is the API's own and never called from the web app.
    expect(c.areaOf('/notifications/unread')).toBe('parties')
    expect(c.areaOf('/auth/not-me')).toBe('auth')
    for (const p of ['/email/webhooks/brevo', '/push', '/me/email', '/studio/emails']) {
      expect(c.areaOf(p), p).not.toBe('notifications')
    }
    expect((await client('auth,parties')).isLive('/push/config')).toBe(false)
  })

  it('maps groups, people, safety, reviews, reports and the report queue to community (Increment 11)', async () => {
    const c = await client('auth,catalogue,circles,community')
    for (const p of [
      '/groups',
      '/groups/grp_1',
      '/groups/grp_1/join',
      '/groups/grp_1/members/pu_1/role',
      '/groups/grp_1/posts/gp_1/replies',
      '/groups/grp_1/watchlist/ttl_1',
      '/groups/grp_1/events',
      '/people',
      '/people/pu_1/follow',
      '/people/pu_1/block',
      '/people/pu_1/mute',
      '/me/safety',
      '/reports',
      '/titles/ttl_1/reviews',
      '/titles/ttl_1/my-review',
      '/titles/ttl_1/rating',
      '/titles/ttl_1/review',
      '/studio/moderation',
      '/studio/moderation/rep_1',
    ]) {
      expect(c.areaOf(p), p).toBe('community')
      expect(c.isLive(p), p).toBe(true)
    }
    // Neighbours that belong to other areas.
    expect(c.areaOf('/people/genevieve-nnaji/titles')).toBe('catalogue')
    expect(c.areaOf('/titles/ttl_1')).toBe('catalogue')
    expect(c.areaOf('/titles/ttl_1/similar')).toBe('catalogue')
    expect(c.areaOf('/studio/moderation/comments')).toBe('circles')
    expect(c.areaOf('/studio/moderation/bans/b1')).toBe('circles')
    expect(c.areaOf('/me/blocks')).toBe('circles')
    for (const p of ['/groupsx', '/people/pu_1', '/me/safetyx', '/reports/r1']) {
      expect(c.areaOf(p), p).not.toBe('community')
    }
    expect((await client('auth,catalogue')).isLive('/groups')).toBe(false)
  })

  it('maps Glow to its own area (D-087)', async () => {
    const c = await client('auth,catalogue,glow')
    expect(c.areaOf('/glow')).toBe('glow')
    expect(c.isLive('/glow')).toBe(true)
    for (const p of ['/glowing', '/glow/history', '/studio/glow']) {
      expect(c.areaOf(p), p).not.toBe('glow')
    }
    expect((await client('auth,catalogue')).isLive('/glow')).toBe(false)
    const p = await client('auth,catalogue,producer')
    expect(p.areaOf('/studio/dashboard')).toBe('producer')
    expect(p.isLive('/studio/dashboard?days=7')).toBe(true)
    expect(p.isLive('/studio/overview')).toBe(false)
    expect((await client('auth,catalogue')).isLive('/studio/dashboard')).toBe(false)
    // Film requests (D-092): the viewer's and the Studio's, and nothing else.
    const r = await client('auth,catalogue,requests')
    for (const path of [
      '/requests',
      '/requests?title_id=ttl_1',
      '/requests/0b5c',
      '/studio/requests?days=28',
      '/studio/requests/link',
      '/studio/requests/decline',
      '/studio/requests/reopen',
    ]) {
      expect(r.areaOf(path), path).toBe('requests')
    }
    for (const path of ['/requests/a/b', '/studio/requests/delete', '/me/requests']) {
      expect(r.areaOf(path), path).not.toBe('requests')
    }
    expect((await client('auth,catalogue')).isLive('/requests')).toBe(false)
    // Producer onboarding (D-101 to D-104): the open call, the licence and episode stills.
    const o = await client('auth,catalogue,onboarding')
    for (const path of [
      '/producer-agreement',
      '/producer-applications',
      '/producer-applications/me',
      '/producer-applications/app_1/withdraw',
      '/studio/applications?status=pending',
      '/studio/applications/app_1/approve',
      '/studio/applications/app_1/decline',
      '/studio/titles/ttl_1/agreement',
      '/studio/titles/ttl_1/episodes/ep_1/frames',
      '/studio/titles/ttl_1/episodes/ep_1/still',
      '/studio/titles/ttl_1/episodes/ep_1/still/upload',
    ]) {
      expect(o.areaOf(path), path).toBe('onboarding')
    }
    // The title and its episode releases stay in the catalogue area.
    expect(o.areaOf('/studio/titles/ttl_1')).toBe('catalogue')
    expect(o.areaOf('/studio/titles/ttl_1/episodes/ep_1/release')).toBe('catalogue')
    for (const path of ['/producer-applications/a/b', '/studio/applications/a/delete']) {
      expect(o.areaOf(path), path).not.toBe('onboarding')
    }
    expect((await client('auth,catalogue')).isLive('/producer-agreement')).toBe(false)
    // Producer payouts (P3): everything under Studio → Payouts, and nothing else.
    const pay = await client('auth,catalogue,payouts')
    for (const path of [
      '/studio/payouts/me',
      '/studio/payouts/banks',
      '/studio/payouts/account/resolve',
      '/studio/payouts/account/pending',
      '/studio/payouts/statements/0b5c.pdf',
      '/studio/payouts/runs',
      '/studio/payouts/runs/0b5c/approve',
      '/studio/payouts/export.csv',
      '/studio/payouts/flags?month=2026-11',
      '/studio/payouts/blocklist',
    ]) {
      expect(pay.areaOf(path), path).toBe('payouts')
      expect(pay.isLive(path), path).toBe(true)
    }
    expect(pay.areaOf('/studio/payments')).toBe('billing')
    expect(pay.areaOf('/studio/payoutsx')).toBeNull()
    expect((await client('auth,catalogue,billing')).isLive('/studio/payouts/me')).toBe(false)
    // Producer trust (P4): reports, leak trace, takedowns, the YouTube search, a title's watermark.
    const pro = await client('auth,catalogue,protection')
    for (const path of [
      '/piracy-reports',
      '/studio/protection/trace',
      '/appeals/abc123',
      '/studio/protection/appeals',
      '/studio/protection/appeals/0b5c/decide',
      '/studio/protection/accounts/0b5c/restrict',
      '/studio/takedowns',
      '/studio/takedowns/0b5c/notice',
      '/studio/monitor',
      '/studio/monitor/hits?status=new',
      '/studio/monitor/run',
      '/studio/titles/0b5c/protection',
    ]) {
      expect(pro.areaOf(path), path).toBe('protection')
      expect(pro.isLive(path), path).toBe(true)
    }
    expect(pro.areaOf('/studio/titles/0b5c')).toBe('catalogue')
    // Food ordering (P5): linking, tools, quotes and orders.
    const food = await client('auth,catalogue,food')
    for (const path of [
      '/food/link',
      '/food/tools',
      '/food/tools/get_menu',
      '/food/quotes',
      '/food/quotes/fq_abc/place',
      '/food/orders',
      '/food/orders/0b5c',
    ]) {
      expect(food.areaOf(path), path).toBe('food')
      expect(food.isLive(path), path).toBe(true)
    }
    expect(food.areaOf('/foodx')).toBeNull()
    expect(pro.areaOf('/studio/titles/0b5c/protectionx')).not.toBe('protection')
    expect(pro.areaOf('/appeals/abc/extra')).not.toBe('protection')
    expect(pro.areaOf('/studio/monitorx')).toBeNull()
    expect((await client('auth,catalogue')).isLive('/studio/takedowns')).toBe(false)
  })

  it('stays fully on the mock without the flag', async () => {
    const c = await client('')
    expect(c.AUTH_LIVE).toBe(false)
    expect(c.isLive('/auth/login')).toBe(false)
  })

  it('sends account requests to the live API with cookies and the CSRF token', async () => {
    const calls = liveServer(true)
    const c = await client('auth')
    await c.api.session()
    await c.api.putWatchlist([])
    const put = calls.find((x) => x.url.endsWith('/api/v1/me/watchlist'))
    expect(put?.url).toBe(`${LIVE}/api/v1/me/watchlist`)
    expect(put?.method).toBe('PUT')
    expect(put?.credentials).toBe('include')
    expect(put?.headers.get('x-csrf-token')).toBe('tok-1')
  })

  it('fetches the CSRF token first when a change comes before any read', async () => {
    const calls = liveServer(true)
    const c = await client('auth')
    await c.api.putWatchlist([])
    expect(calls[0]?.url).toBe(`${LIVE}/api/v1/auth/session`)
    expect(calls.at(-1)?.headers.get('x-csrf-token')).toBe('tok-1')
  })

  it('gives the mock the live identity and Studio roles before its first answer', async () => {
    liveServer(true)
    const c = await client('auth')
    await c.api.home()
    const identity = await import('@/mocks/identity')
    expect(identity.liveViewer()?.user.id).toBe('usr-live')
    expect(identity.liveRoles()).toEqual(['admin'])
    const { viewer } = await import('@/mocks/data/accounts')
    expect(viewer()?.profile?.id).toBe('pro-live')
  })

  it('signs the mock out with the live session', async () => {
    liveServer(true)
    const c = await client('auth')
    await c.api.home()
    await c.api.logout()
    const identity = await import('@/mocks/identity')
    expect(identity.liveViewer()).toBeNull()
    expect(identity.liveRoles()).toEqual([])
  })

  it('treats a signed-out live session as a guest in the mock', async () => {
    liveServer(false)
    const c = await client('auth')
    await c.api.home()
    const identity = await import('@/mocks/identity')
    expect(identity.liveViewer()).toBeNull()
  })
})

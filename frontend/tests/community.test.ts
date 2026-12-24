import { beforeEach, describe, expect, it } from 'vitest'

import { clipsApi, circlesApi } from '@/lib/api/circles'
import { api } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import { socialApi } from '@/lib/api/social'
import { clipProblem, defaultRange } from '@/lib/clips'
import { resetAccounts } from '@/mocks/data/accounts'
import { allTitles, findTitle } from '@/mocks/data/catalogue'
import { resetCircles } from '@/mocks/data/circles'
import { resetClips } from '@/mocks/data/clips'
import { reportsQueue, resetCommunity } from '@/mocks/data/community'
import { resetSocial } from '@/mocks/data/social'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function expectCode(p: Promise<unknown>, code: string, status?: number) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject(status ? { code, status } : { code })
}

/** Signs up and picks the first profile, as the app does after onboarding. */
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

beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetSocial()
  resetCircles()
  resetClips()
  resetCommunity()
})

describe('Movie Circles', () => {
  it('only returns comments up to the viewer’s moment and counts the rest', async () => {
    const early = await circlesApi.window('okada-kings', { to: 10 })
    const later = await circlesApi.window('okada-kings', { to: 50 })
    expect(early.items.every((c) => c.movie_time_sec <= 10)).toBe(true)
    expect(later.items.length).toBeGreaterThan(early.items.length)
    expect(early.items.length + early.hidden_after).toBe(later.items.length + later.hidden_after)
    expect(early.viewers).toBeGreaterThan(0)
  })

  it('keeps After the credits locked until the viewer finishes', async () => {
    await expectCode(
      circlesApi.window('okada-kings', { to: 20, thread: 'after_credits' }),
      'CIRCLE_LOCKED',
      403,
    )
    const after = await circlesApi.window('okada-kings', {
      to: 60,
      thread: 'after_credits',
      unlocked: true,
    })
    expect(after.items.length).toBeGreaterThan(0)
    expect(after.items.every((c) => c.thread === 'after_credits')).toBe(true)
  })

  it('lets guests read but not post; Private comments are notes only their author sees', async () => {
    await expectCode(
      circlesApi.post('okada-kings', {
        text: 'Hi',
        movie_time_sec: 5,
        spoiler: false,
        thread: 'scene',
        episode_id: null,
      }),
      'UNAUTHENTICATED',
      401,
    )
    await signUp('ada@example.com', 'Ada')
    const note = await circlesApi.post('okada-kings', {
      text: 'Note to self',
      movie_time_sec: 5,
      spoiler: false,
      thread: 'scene',
      episode_id: null,
    })
    expect(note.visibility).toBe('private')
    expect(
      (await circlesApi.window('okada-kings', { to: 6 })).items.some((c) => c.id === note.id),
    ).toBe(true)
    await signUp('bo@example.com', 'Bo')
    expect(
      (await circlesApi.window('okada-kings', { to: 6 })).items.some((c) => c.id === note.id),
    ).toBe(false)
  })

  it('applies the privacy mode, slow mode and the word filter', async () => {
    await signUp('ada@example.com', 'Ada')
    const s = await api.settings()
    await api.putSettings({ ...s, privacy: { ...s.privacy, circle_mode: 'anonymous' } })
    const c = await circlesApi.post('okada-kings', {
      text: 'Wow',
      movie_time_sec: 7,
      spoiler: true,
      thread: 'scene',
      episode_id: null,
    })
    expect(c.author).toBeNull()
    expect(c.spoiler).toBe(true)
    await expectCode(
      circlesApi.post('okada-kings', {
        text: 'Again',
        movie_time_sec: 8,
        spoiler: false,
        thread: 'scene',
        episode_id: null,
      }),
      'SLOW_MODE',
      429,
    )
    localStorage.setItem(
      'afterglow:mock-circles:v1',
      JSON.stringify({
        ...JSON.parse(localStorage.getItem('afterglow:mock-circles:v1')!),
        last_post: {},
      }),
    )
    await expectCode(
      circlesApi.post('okada-kings', {
        text: 'you idiot',
        movie_time_sec: 9,
        spoiler: false,
        thread: 'scene',
        episode_id: null,
      }),
      'COMMENT_FILTERED',
      422,
    )
  })

  it('counts likes once per account', async () => {
    await signUp('ada@example.com', 'Ada')
    const w = await circlesApi.window('okada-kings', { to: 60 })
    const target = w.items[0]!
    const liked = await circlesApi.like(target.id, true)
    expect(liked).toEqual({ likes: target.likes + 1, liked: true })
    expect((await circlesApi.like(target.id, true)).likes).toBe(target.likes + 1)
    expect((await circlesApi.like(target.id, false)).likes).toBe(target.likes)
  })
})

describe('clips', () => {
  it('follows the length and no-endings rules', () => {
    expect(clipProblem(0, 61, 60)).toMatch(/60 seconds/)
    expect(clipProblem(10, 11, 60)).toMatch(/3 seconds/)
    expect(clipProblem(40, 52, 60)).toMatch(/endings/)
    expect(clipProblem(10, 40, 60)).toBeNull()
    const [a, b] = defaultRange(58, 60)
    expect(b).toBeLessThanOrEqual(51)
    expect(clipProblem(a, b, 60)).toBeNull()
  })

  it('needs an account and a title that allows clips; the page is public', async () => {
    const body = {
      title_id: 'okada-kings',
      episode_id: null,
      start_sec: 5,
      end_sec: 20,
      caption: 'This!',
    }
    await expectCode(clipsApi.create(body), 'UNAUTHENTICATED', 401)
    await signUp('ada@example.com', 'Ada')
    await expectCode(clipsApi.create({ ...body, end_sec: 55 }), 'CLIP_TOO_LATE', 422)
    const clip = await clipsApi.create(body)
    expect(clip.share_path).toBe(`/clips/${clip.id}`)
    expect(clip.sources[0]!.url).toContain('clip=5-20')
    expect((await clipsApi.mine()).items).toHaveLength(1)
    await api.logout()
    const seen = await clipsApi.get(clip.id)
    expect(seen.mine).toBe(false)
    expect(seen.by).toBe('Ada')
  })

  it('refuses titles whose licence forbids clips', async () => {
    await signUp('ada@example.com', 'Ada')
    const noClips = allTitles().filter((t) => !findTitle(t.id)?.clips_allowed)
    expect(noClips.length).toBeGreaterThan(0)
    await expectCode(
      clipsApi.create({
        title_id: noClips[0]!.id,
        episode_id: null,
        start_sec: 1,
        end_sec: 10,
        caption: '',
      }),
      'CLIPS_NOT_ALLOWED',
      403,
    )
  })
})

describe('community', () => {
  it('is for accounts; guests can only find public groups', async () => {
    expect((await communityApi.groups('discover')).items.length).toBeGreaterThan(0)
    await expectCode(communityApi.posts('grp_nollywood'), 'UNAUTHENTICATED', 401)
    await expectCode(communityApi.groups('mine'), 'UNAUTHENTICATED', 401)
  })

  it('seeds two groups and lets members post every kind', async () => {
    await signUp('ada@example.com', 'Ada')
    const mine = (await communityApi.groups('mine')).items
    expect(mine.map((g) => g.id).sort()).toEqual(['grp_anime', 'grp_nollywood'])
    const g = 'grp_nollywood'
    const posts = (await communityApi.posts(g)).items
    expect(new Set(posts.map((p) => p.kind))).toEqual(
      new Set(['message', 'title', 'poll', 'debate']),
    )
    await communityApi.post(g, { kind: 'message', text: 'Hello', spoiler: false })
    await expectCode(
      communityApi.post(g, { kind: 'message', text: 'Again', spoiler: false }),
      'SLOW_MODE',
      429,
    )
  })

  it('counts one poll vote and one debate side per account, with replies by side', async () => {
    await signUp('ada@example.com', 'Ada')
    const posts = (await communityApi.posts('grp_nollywood')).items
    const poll = posts.find((p) => p.kind === 'poll')!
    const before = poll.kind === 'poll' ? poll.poll.total : 0
    await communityApi.vote('grp_nollywood', poll.id, 'a')
    const after = await communityApi.vote('grp_nollywood', poll.id, 'b')
    expect(after.kind === 'poll' && after.poll.total).toBe(before + 1)
    expect(after.kind === 'poll' && after.poll.my_vote).toBe('b')
    const debate = posts.find((p) => p.kind === 'debate')!
    const d = await communityApi.side('grp_nollywood', debate.id, 'disagree')
    expect(d.kind === 'debate' && d.debate.my_side).toBe('disagree')
    await communityApi.reply('grp_nollywood', debate.id, 'agree', 'Fair point')
    const replies = (await communityApi.replies('grp_nollywood', debate.id)).items
    expect(replies.filter((r) => r.side === 'agree')).toHaveLength(2)
  })

  it('hides private groups from outsiders and opens them with the invite link', async () => {
    await signUp('owner@example.com', 'Olu')
    const g = await communityApi.create({
      name: 'Secret Cinema',
      description: '',
      visibility: 'private',
    })
    expect(g.role).toBe('owner')
    const [, token] = g.invite_path!.split('/').pop()!.split('.')
    await signUp('guest@example.com', 'Gbemi')
    await expectCode(communityApi.group(g.id), 'GROUP_NOT_FOUND', 404)
    expect((await communityApi.groups('discover')).items.some((x) => x.id === g.id)).toBe(false)
    await expectCode(communityApi.join(g.id, 'wrong'), 'GROUP_INVITE_INVALID', 404)
    const joined = await communityApi.join(g.id, token)
    expect(joined.role).toBe('member')
    expect(joined.invite_path).toBeNull()
    await expectCode(communityApi.regenerateInvite(g.id), 'GROUP_ADMIN_ONLY', 403)
    await signIn('owner@example.com')
    await communityApi.regenerateInvite(g.id)
    await signUp('late@example.com', 'Late')
    await expectCode(communityApi.join(g.id, token), 'GROUP_INVITE_INVALID', 404)
  })

  it('lets owners and admins moderate; members cannot', async () => {
    await signUp('ada@example.com', 'Ada')
    const posts = (await communityApi.posts('grp_nollywood')).items
    await expectCode(
      communityApi.deletePost('grp_nollywood', posts[0]!.id),
      'GROUP_ADMIN_ONLY',
      403,
    )
    await expectCode(
      communityApi.removeMember('grp_nollywood', 'per_kofi'),
      'GROUP_ADMIN_ONLY',
      403,
    )
    await expectCode(
      communityApi.setRole('grp_nollywood', 'per_kofi', 'admin'),
      'GROUP_OWNER_ONLY',
      403,
    )
    const own = await communityApi.create({ name: 'Mine', description: '', visibility: 'public' })
    await expectCode(communityApi.leave(own.id), 'OWNER_CANNOT_LEAVE', 409)
  })

  it('a group party invites the group’s members', async () => {
    await signUp('ada@example.com', 'Ada')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      invite: [],
      group_id: 'grp_nollywood',
    })
    expect(party.invited.map((p) => p.id).sort()).toEqual([
      'per_amaka',
      'per_kofi',
      'per_tunde',
      'per_zainab',
    ])
    await expectCode(
      socialApi.createParty({
        title_id: 'okada-kings',
        starts_at: null,
        invite: [],
        group_id: 'grp_seoul',
      }),
      'GROUP_NOT_FOUND',
      404,
    )
  })

  it('blocking hides posts and invites; muting folds posts; reports reach the queue', async () => {
    await signUp('ada@example.com', 'Ada')
    expect((await socialApi.parties('invites')).items.some((p) => p.host.id === 'per_amaka')).toBe(
      true,
    )
    await communityApi.setSafety('per_amaka', 'block', true)
    await communityApi.setSafety('per_tunde', 'mute', true)
    const posts = (await communityApi.posts('grp_nollywood')).items
    expect(posts.some((p) => p.author.id === 'per_amaka')).toBe(false)
    expect(posts.filter((p) => p.author.id === 'per_tunde').every((p) => p.folded)).toBe(true)
    expect((await socialApi.parties('invites')).items.some((p) => p.host.id === 'per_amaka')).toBe(
      false,
    )
    await communityApi.report({ kind: 'post', id: posts[0]!.id }, 'spam')
    expect(reportsQueue()[0]).toMatchObject({ reason: 'spam', status: 'open' })
    await expectCode(
      communityApi.report({ kind: 'post', id: posts[0]!.id }, 'nope' as 'spam'),
      'VALIDATION_ERROR',
      422,
    )
  })

  it('rates first, then reviews; reviews join the title’s list', async () => {
    await signUp('ada@example.com', 'Ada')
    await expectCode(
      communityApi.review('okada-kings', 'Great film all round.', false),
      'RATING_REQUIRED',
      422,
    )
    await expectCode(communityApi.rate('okada-kings', 6), 'VALIDATION_ERROR', 422)
    await communityApi.rate('okada-kings', 4)
    const mine = await communityApi.review('okada-kings', 'Great film all round.', true)
    expect(mine).toMatchObject({
      rating: 4,
      review: { body: 'Great film all round.', spoiler: true, author: 'Ada' },
    })
    const list = await api.reviews('okada-kings')
    expect(list.items[0]!.body).toBe('Great film all round.')
  })
})

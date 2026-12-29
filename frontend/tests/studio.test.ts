import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { api, apiRequest } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import { startUpload, studioApi } from '@/lib/api/studio'
import { uploadFile } from '@/lib/api/upload'
import type { LicenceType } from '@/lib/api/types'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetCommunity } from '@/mocks/data/community'
import {
  failMockSubtitles,
  ladderFor,
  resetStudio,
  setStudioClock,
  setStudioPartSize,
} from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'
import { acceptLicence } from './utils/licence'

const PART_SIZE = 64 * 1024

async function signUp(email: string, name = 'Ada') {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: 'films4ever', display_name: name })
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
}

let now = Date.parse('2026-12-01T12:00:00Z')
beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetStudio()
  resetCommunity()
  now = Date.parse('2026-12-01T12:00:00Z')
  setStudioClock(() => now)
  setStudioPartSize(PART_SIZE)
})
afterEach(() => {
  setStudioClock(null)
  setStudioPartSize(null)
})

const meta = {
  duration_sec: 600,
  width: 1920,
  height: 1080,
  rights_basis: 'owner' as const,
  rights_confirmed: true,
}

async function upload(titleId: string, size = PART_SIZE * 2 + 1000) {
  const file = new File([new Uint8Array(size)], 'film.mp4', { type: 'video/mp4' })
  const session = await startUpload({
    title_id: titleId,
    filename: file.name,
    size,
    type: file.type,
    ...meta,
  })
  return uploadFile(file, session, { parallel: 3 })
}

describe('Studio access', () => {
  it('is for staff and creators only', async () => {
    await expect(studioApi.overview()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await signUp('viewer@example.com')
    await expect(studioApi.overview()).rejects.toMatchObject({
      code: 'STUDIO_FORBIDDEN',
      status: 403,
    })
    expect((await studioApi.me()).roles).toEqual([])
  })

  it('creators see only their own submissions and cannot publish, edit rights or open admin pages', async () => {
    await signUp('creator@example.com', 'Cee')
    await studioApi.previewRole('creator')
    expect((await studioApi.titles()).items).toHaveLength(0)
    const t = await studioApi.create({ title: 'My Short', kind: 'movie' })
    expect(t.submitted_by).not.toBeNull()
    expect((await studioApi.titles()).items.map((x) => x.id)).toEqual([t.id])
    await expect(studioApi.rights(t.id, t.rights)).rejects.toMatchObject({
      code: 'STUDIO_FORBIDDEN',
    })
    await expect(studioApi.status(t.id, { status: 'published' })).rejects.toMatchObject({
      code: 'STUDIO_FORBIDDEN',
    })
    await expect(studioApi.users()).rejects.toMatchObject({ code: 'STUDIO_FORBIDDEN' })
    await expect(studioApi.collections()).rejects.toMatchObject({ code: 'STUDIO_FORBIDDEN' })
    await expect(studioApi.moderation()).rejects.toMatchObject({ code: 'STUDIO_FORBIDDEN' })
    await expect(studioApi.title('okada-kings')).rejects.toMatchObject({ code: 'TITLE_NOT_FOUND' })
    // A producer's title goes to review only with the online licence accepted (D-102).
    await expect(studioApi.status(t.id, { status: 'in_review' })).rejects.toMatchObject({
      code: 'AGREEMENT_REQUIRED',
    })
    await acceptLicence(t.id)
    expect((await studioApi.status(t.id, { status: 'in_review' })).status).toBe('in_review')
  })

  it('the producer dashboard is labelled demo and scoped to the producer (D-090)', async () => {
    await expect(studioApi.dashboard(28)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await signUp('viewer2@example.com')
    await expect(studioApi.dashboard(28)).rejects.toMatchObject({ code: 'STUDIO_FORBIDDEN' })
    await studioApi.previewRole('creator')
    const own = await studioApi.dashboard(7)
    expect(own).toMatchObject({ source: 'demo', scope: 'own', days: 7, titles: [], scenes: [] })
    expect(own.daily).toHaveLength(7)
    expect(own.daily.at(-1)?.day).toBe(own.until)
    await expect(studioApi.dashboard(5 as 7)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('staff see every title on the dashboard, with demo earnings', async () => {
    await signUp('admin2@example.com')
    await studioApi.previewRole('admin')
    const all = await studioApi.dashboard(90)
    expect(all).toMatchObject({ source: 'demo', scope: 'all' })
    expect(all.titles.length).toBeGreaterThan(0)
    expect(all.totals.views).toBe(all.daily.reduce((n, d) => n + d.views, 0))
    expect(all.earnings?.amount_kobo).toBeGreaterThan(0)
    expect(all.scenes.length).toBeLessThanOrEqual(5)
    expect(all.scenes.every((x) => x.end_sec - x.start_sec === 10)).toBe(true)
    const week = await studioApi.dashboard(7)
    expect(week.totals.views).toBeLessThan(all.totals.views)
  })

  it('admins grant roles, but cannot drop their own admin role', async () => {
    await signUp('other@example.com', 'Bo')
    await signUp('admin@example.com')
    const me = await studioApi.previewRole('admin')
    expect(me.roles).toEqual(['admin'])
    const users = (await studioApi.users()).items
    const bo = users.find((u) => u.email === 'other@example.com')!
    expect((await studioApi.setRoles(bo.id, ['moderator'])).roles).toEqual(['moderator'])
    const self = users.find((u) => u.email === 'admin@example.com')!
    await expect(studioApi.setRoles(self.id, [])).rejects.toMatchObject({ code: 'LAST_ADMIN' })
    expect((await studioApi.audit()).items[0]!.action).toBe('roles set: moderator')
  })
})

describe('uploads and processing', () => {
  it('validates type and size before any upload', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const t = await studioApi.create({ title: 'New Film', kind: 'movie' })
    await expect(
      startUpload({
        title_id: t.id,
        filename: 'a.avi',
        size: 10,
        type: 'video/x-msvideo',
        ...meta,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD_TYPE' })
    await expect(
      startUpload({
        title_id: t.id,
        filename: 'a.mp4',
        size: 51 * 1024 ** 3,
        type: 'video/mp4',
        ...meta,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD_SIZE' })
  })

  it('uploads in parts, resumes the same session, completes once, then runs the stages', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const t = await studioApi.create({ title: 'New Film', kind: 'movie' })
    const size = PART_SIZE * 2 + 1000
    const a = await startUpload({
      title_id: t.id,
      filename: 'film.mp4',
      size,
      type: 'video/mp4',
      ...meta,
    })
    expect(a.parts).toHaveLength(3)
    expect(a.parts.every((p) => !p.done)).toBe(true)
    const again = await startUpload({
      title_id: t.id,
      filename: 'film.mp4',
      size,
      type: 'video/mp4',
      ...meta,
    })
    expect(again.id).toBe(a.id)

    const job = await upload(t.id, size)
    expect(job.stage).toBe('probe')
    expect(job.ladder.filter((r) => r.codec === 'h264').map((r) => r.height)).toEqual([
      240, 360, 480, 720, 1080,
    ])
    await expect(studioApi.status(t.id, { status: 'published' })).rejects.toMatchObject({
      code: 'RIGHTS_INVALID',
    })
    const withRights = await studioApi.title(t.id)
    expect(withRights.publish_blockers).toContain('Proof of licence')
    // D-088: direct licences only; public-domain and Creative Commons types are refused.
    await expect(
      studioApi.rights(t.id, {
        ...withRights.rights,
        licence_type: 'cc_by' as LicenceType,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await studioApi.rights(t.id, {
      ...withRights.rights,
      licence_type: 'direct_exclusive',
      licence_source: 'Licensed by the film-maker',
      licence_proof_url: 'https://example.org/release.pdf',
      owner: 'Studio Ltd',
      territories: ['NG'],
    })
    await expect(studioApi.status(t.id, { status: 'published' })).rejects.toMatchObject({
      code: 'VIDEO_NOT_READY',
    })
    expect((await studioApi.jobs()).items[0]!.stage).toBe('probe')
    now += 4_000 // probe 3 s
    expect((await studioApi.jobs()).items[0]!.stage).toBe('waiting')
    now += 3_000 // the rest of waiting, then 2 s into H.264 (12 s): renditions run at once
    const encoding = (await studioApi.jobs()).items[0]!
    expect(encoding.stage).toBe('h264')
    const h264 = encoding.renditions.filter((r) => r.stage === 'h264')
    expect(h264.map((r) => r.name)).toEqual([
      'posters',
      'audio_0',
      'h264_240p',
      'h264_360p',
      'h264_480p',
      'h264_720p',
      'h264_1080p',
    ])
    // The cheap ones are done; the bigger rungs are all running together.
    expect(h264.filter((r) => r.status === 'done').map((r) => r.name)).toEqual([
      'posters',
      'audio_0',
      'h264_240p',
      'h264_360p',
    ])
    expect(h264.filter((r) => r.status === 'running').map((r) => r.name)).toEqual([
      'h264_480p',
      'h264_720p',
      'h264_1080p',
    ])
    expect(encoding.published).toBe(false)
    expect(
      encoding.renditions.filter((r) => r.stage === 'av1').every((r) => r.status === 'pending'),
    ).toBe(true)
    await expect(studioApi.status(t.id, { status: 'published' })).rejects.toMatchObject({
      code: 'VIDEO_NOT_READY',
    })
    now += 5_000 // up to 720p done: published while 1080p still encodes (D-072)
    const live = (await studioApi.jobs()).items[0]!
    expect(live.stage).toBe('h264')
    expect(live.published).toBe(true)
    expect(live.renditions.find((r) => r.name === 'h264_720p')?.status).toBe('done')
    expect(live.renditions.find((r) => r.name === 'h264_1080p')?.status).toBe('running')
    now += 6_000 // the rest of H.264: AV1 next
    expect((await studioApi.jobs()).items[0]!.stage).toBe('av1')
    now += 30_000
    expect((await studioApi.jobs()).items[0]!.stage).toBe('ready')
    expect((await studioApi.status(t.id, { status: 'published' })).status).toBe('published')
  })

  it('refuses completion with a missing part, and failed jobs can be retried only when recoverable', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const t = await studioApi.create({ title: 'Tiny', kind: 'movie' })
    const s = await startUpload({
      title_id: t.id,
      filename: 'tiny.mp4',
      size: 100,
      type: 'video/mp4',
      duration_sec: 1,
      width: 640,
      height: 360,
      rights_basis: 'licensed',
      rights_confirmed: true,
    })
    await expect(
      apiRequest(`/studio/uploads/${s.id}/complete`, {
        method: 'POST',
        idempotencyKey: 'k1',
        body: { sha256: 'a'.repeat(64), parts: [] },
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD_INCOMPLETE' })
    const file = new File([new Uint8Array(100)], 'tiny.mp4', { type: 'video/mp4' })
    const job = await uploadFile(file, s)
    expect(job.stage).toBe('failed')
    expect(job.ladder.filter((r) => r.codec === 'h264').map((r) => r.height)).toEqual([240, 360])
    await expect(studioApi.retry(job.id)).rejects.toMatchObject({ code: 'JOB_UNRECOVERABLE' })
  })

  it('never upscales: the ladder stops at the source, as the encoder plans it', () => {
    expect(
      ladderFor(1280, 720)
        .filter((r) => r.codec === 'av1')
        .map((r) => r.height),
    ).toEqual([240, 360, 480, 720])
    expect(ladderFor(1920, 1080).find((r) => r.height === 240)?.width).toBe(426)
    // Below 240p: one rung at the source's own size.
    expect(ladderFor(256, 144).map((r) => [r.width, r.height])).toEqual([
      [256, 144],
      [256, 144],
    ])
    // Scope keeps its shape; 4K stops at 1080p.
    expect(
      ladderFor(1920, 804)
        .filter((r) => r.codec === 'h264')
        .at(-1),
    ).toMatchObject({
      width: 1920,
      height: 804,
    })
    expect(Math.max(...ladderFor(3840, 2160).map((r) => r.height))).toBe(1080)
  })
})

describe('publishing, subtitles, collections and moderation', () => {
  it('schedules only in the future, and sends titles back to the creator with a note', async () => {
    await signUp('creator@example.com', 'Cee')
    await studioApi.previewRole('creator')
    const t = await studioApi.create({ title: 'Submitted', kind: 'movie' })
    await acceptLicence(t.id)
    await studioApi.status(t.id, { status: 'in_review' })
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const back = await studioApi.status(t.id, { status: 'draft', note: 'Add a synopsis' })
    expect(back.review_note).toBe('Add a synopsis')
    await expect(
      studioApi.status('okada-kings', {
        status: 'scheduled',
        publish_at: new Date(now - 1000).toISOString(),
      }),
    ).rejects.toMatchObject({
      code: 'STATUS_CONFLICT',
    })
    await studioApi.status('okada-kings', { status: 'draft' })
    await expect(
      studioApi.status('okada-kings', {
        status: 'scheduled',
        publish_at: new Date(now - 1000).toISOString(),
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    const s = await studioApi.status('okada-kings', {
      status: 'scheduled',
      publish_at: new Date(now + 86_400_000).toISOString(),
    })
    expect(s.status).toBe('scheduled')
  })

  it('validates metadata', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    await expect(studioApi.update('okada-kings', { runtime_min: 0 })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    await expect(
      studioApi.update('okada-kings', {
        markers: { intro: [30, 10], recap: null, credits_start: null },
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    expect((await studioApi.update('okada-kings', { tagline: 'New line' })).tagline).toBe(
      'New line',
    )
  })

  it('keeps the hero first and holds only published titles', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const cols = (await studioApi.collections()).items
    expect(cols[0]!.kind).toBe('hero')
    expect((await studioApi.moveCollection(cols[1]!.id, 'up')).items[0]!.kind).toBe('hero')
    const draft = await studioApi.create({ title: 'Draft Only', kind: 'movie' })
    await expect(
      studioApi.saveCollection(cols[1]!.id, { title_ids: [draft.id] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(studioApi.saveCollection(cols[0]!.id, { title_ids: [] })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
  })

  it('moderators resolve community reports', async () => {
    await signUp('reporter@example.com', 'Rae')
    const { items } = await communityApi.groups('mine')
    const posts = await communityApi.posts(items[0]!.id)
    await communityApi.report({ kind: 'post', id: posts.items[0]!.id }, 'spam', 'ads')
    await signUp('mod@example.com', 'Mo')
    await studioApi.previewRole('admin')
    const queue = (await studioApi.moderation()).items
    expect(queue).toHaveLength(1)
    expect(queue[0]).not.toHaveProperty('by')
    expect((await studioApi.moderate(queue[0]!.id, 'dismiss')).status).toBe('dismissed')
  })
})

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))
const SRT =
  '1\n00:00:01,000 --> 00:00:02,000\n<i>Hello</i>\n\n2\n00:00:05,000 --> 00:00:06,000\nBye\n'

describe('subtitles (D-073)', () => {
  it('reviews an auto draft before viewers see it, and never overwrites a newer save', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const list = await studioApi.subtitles('okada-kings')
    expect(list.asset_id).toBe('asset_sample')
    const [auto] = list.items
    expect(auto).toMatchObject({ origin: 'auto', status: 'draft', language: 'en' })
    const draft = await studioApi.subtitleTrack('okada-kings', auto!.id)
    expect(draft.cues[0]!.text).toBe('Every film hits harder when you are not alone.')
    await expect(
      studioApi.saveSubtitles(
        'okada-kings',
        auto!.id,
        [{ start: 5, end: 2, text: 'x' }],
        draft.version,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Cue 1 needs an end after its start.',
    })
    const saved = await studioApi.saveSubtitles(
      'okada-kings',
      auto!.id,
      [{ start: 1, end: 2, text: ' Hello \n there ' }],
      draft.version,
    )
    expect(saved.cues).toEqual([{ start: 1, end: 2, text: 'Hello\nthere' }])
    expect(saved.status).toBe('draft')
    // Made on the old version: refused.
    await expect(
      studioApi.saveSubtitles('okada-kings', auto!.id, saved.cues, draft.version),
    ).rejects.toMatchObject({ code: 'SUBTITLES_CHANGED' })
    await expect(
      studioApi.approveSubtitles('okada-kings', auto!.id, draft.version),
    ).rejects.toMatchObject({ code: 'SUBTITLES_CHANGED' })
    const live = await studioApi.approveSubtitles('okada-kings', auto!.id, saved.version)
    expect(live).toMatchObject({ status: 'ready', reviewed_by: 'Ada' })
    await expect(
      studioApi.approveSubtitles('okada-kings', auto!.id, live.version),
    ).rejects.toMatchObject({ code: 'SUBTITLES_NOT_DRAFT' })
    expect((await studioApi.withdrawSubtitles('okada-kings', auto!.id)).status).toBe('draft')
    // Auto tracks stay with the film.
    await expect(studioApi.deleteSubtitles('okada-kings', auto!.id)).rejects.toMatchObject({
      code: 'SUBTITLES_AUTO',
    })
    // A failed run can be retried.
    failMockSubtitles(auto!.id)
    await expect(studioApi.retrySubtitles('okada-kings', 'sub_missing')).rejects.toMatchObject({
      code: 'SUBTITLES_NOT_FOUND',
    })
    const failed = (await studioApi.subtitles('okada-kings')).items[0]!
    expect(failed).toMatchObject({
      status: 'failed',
      error: 'Transcribing failed: the sandbox ran out of memory',
    })
    expect((await studioApi.retrySubtitles('okada-kings', auto!.id)).status).toBe('queued')
    expect((await studioApi.subtitles('okada-kings')).items[0]!.status).toBe('draft')
  })

  it('takes creator uploads, replacing the same language, and checks them', async () => {
    await signUp('admin@example.com')
    await studioApi.previewRole('admin')
    const up = await studioApi.uploadSubtitles('okada-kings', {
      language: 'en',
      format: 'srt',
      data: b64(SRT),
    })
    expect(up).toMatchObject({ origin: 'upload', status: 'ready', label: 'English', cue_count: 2 })
    expect(up.cues[0]!.text).toBe('Hello')
    const again = await studioApi.uploadSubtitles('okada-kings', {
      language: 'en',
      label: 'English (SDH)',
      format: 'srt',
      data: b64(SRT),
    })
    expect(again).toMatchObject({ id: up.id, version: 2, label: 'English (SDH)' })
    // Windows-1252 files (older .srt) read correctly.
    const cafe = Uint8Array.from(
      [...'1\n00:00:01,000 --> 00:00:02,000\nCaf'].map((c) => c.charCodeAt(0)).concat([0xe9, 10]),
    )
    const fr = await studioApi.uploadSubtitles('okada-kings', {
      language: 'fr',
      format: 'srt',
      data: btoa(String.fromCharCode(...cafe)),
    })
    expect(fr.cues[0]!.text).toBe('Café')
    for (const [body, code] of [
      [{ language: 'english', format: 'srt', data: b64(SRT) }, 'VALIDATION_ERROR'],
      [{ language: 'en', format: 'vtt', data: b64(SRT) }, 'VALIDATION_ERROR'],
      [{ language: 'en', format: 'srt', data: 'not base64!' }, 'VALIDATION_ERROR'],
      [
        { language: 'en', format: 'srt', data: b64('1\n02:00:00,000 --> 02:00:01,000\nLate\n') },
        'VALIDATION_ERROR',
      ],
    ] as const) {
      await expect(studioApi.uploadSubtitles('okada-kings', body)).rejects.toMatchObject({ code })
    }
    await studioApi.deleteSubtitles('okada-kings', fr.id)
    // The English draft, the Yorùbá track left untranscribed (D-076), the upload.
    const left = (await studioApi.subtitles('okada-kings')).items
    expect(left.map((t) => [t.origin, t.status])).toEqual([
      ['auto', 'draft'],
      ['auto', 'skipped'],
      ['upload', 'ready'],
    ])
  })

  it('transcribes an upload beside the encoder, and creators edit only their own', async () => {
    await signUp('maker@example.com', 'Maker')
    await studioApi.previewRole('creator')
    const t = await studioApi.create({ title: 'Mine', kind: 'movie' })
    // Nothing to time subtitles to yet.
    expect(await studioApi.subtitles(t.id)).toEqual({
      asset_id: null,
      duration_sec: null,
      items: [],
    })
    await expect(
      studioApi.uploadSubtitles(t.id, { language: 'en', format: 'srt', data: b64(SRT) }),
    ).rejects.toMatchObject({ code: 'SUBTITLES_NO_VIDEO' })
    await upload(t.id, PART_SIZE + 10)
    now += 6_000 // checked, queued: 1 s into H.264
    let [job] = (await studioApi.jobs()).items
    expect(job!.stage).toBe('h264')
    expect(job!.subtitles).toMatchObject([{ language: 'en', status: 'running' }])
    now += 10_000
    ;[job] = (await studioApi.jobs()).items
    expect(job!.subtitles[0]!.status).toBe('draft')
    const [auto] = (await studioApi.subtitles(t.id)).items
    expect(auto!.status).toBe('draft')
    // Seed titles are not theirs.
    await expect(studioApi.subtitles('okada-kings')).rejects.toMatchObject({
      code: 'TITLE_NOT_FOUND',
    })
  })
})

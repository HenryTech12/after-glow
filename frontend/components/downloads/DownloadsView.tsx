'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { SignInGate } from '@/components/social/SignInGate'
import { Dialog } from '@/components/ui/Dialog'
import { api, ApiError } from '@/lib/api/client'
import { downloadsApi } from '@/lib/api/downloads'
import type { DownloadOption, PlaybackSession, TitleDetail } from '@/lib/api/types'
import { BRAND_NAME } from '@/lib/brand'
import { artSeed } from '@/lib/catalogue'
import {
  enqueue,
  offlineMaster,
  offlineSession,
  pause,
  pump,
  removeDownload,
  resume,
  watchConditions,
} from '@/lib/downloads/manager'
import {
  type DownloadItem,
  isExpired,
  rehydrateDownloads,
  useDownloads,
} from '@/lib/downloads/store'
import { useOnlineStatus } from '@/lib/hooks/useOnlineStatus'
import { episodeLabel } from '@/lib/store/progress'
import { progressFor, rehydrateProgress, useProgress } from '@/lib/store/progress'
import { useSession } from '@/lib/session'

const Player = lazy(() => import('@/components/player/Player').then((m) => ({ default: m.Player })))

const STATE_LABEL: Record<DownloadItem['state'], string> = {
  queued: 'Waiting to download',
  downloading: 'Downloading',
  paused: 'Paused',
  waiting_network: 'Waiting for a connection',
  waiting_wifi: 'Waiting for Wi-Fi',
  scheduled: 'Waiting for the night window',
  done: 'Downloaded',
  error: 'Stopped',
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

function expiresIn(iso: string, now: number): string {
  const ms = Date.parse(iso) - now
  if (ms <= 0) return 'Expired'
  const days = Math.ceil(ms / 86_400_000)
  if (ms >= 86_400_000) return `Expires in ${days} day${days === 1 ? '' : 's'}`
  const hours = Math.max(1, Math.floor(ms / 3_600_000))
  return `Expires in ${hours} hour${hours === 1 ? '' : 's'}`
}

function AddDialog({
  slug,
  onClose,
  userId,
}: {
  slug: string
  onClose: () => void
  userId: string
}) {
  const [title, setTitle] = useState<TitleDetail | null>(null)
  const [options, setOptions] = useState<DownloadOption[] | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [episode, setEpisode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    Promise.all([api.title(slug, ac.signal), downloadsApi.options(slug, ac.signal)])
      .then(([t, o]) => {
        setTitle(t)
        setOptions(o.items)
        // Standard quality by default: a sensible size on mobile data plans.
        setHeight(o.items.find((x) => x.height === 360)?.height ?? o.items[0]?.height ?? null)
        setEpisode(t.kind === 'series' ? (t.seasons[0]?.episodes[0]?.id ?? null) : null)
      })
      .catch((err: unknown) => {
        if (!ac.signal.aborted)
          setError(err instanceof ApiError ? err.message : 'Could not load the download options.')
      })
    return () => ac.abort()
  }, [slug])
  const start = async () => {
    if (!title || height === null) return
    setBusy(true)
    setError(null)
    try {
      enqueue(
        await downloadsApi.create({ title_id: title.id, episode_id: episode, height }),
        userId,
      )
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The download did not start. Try again.')
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title={title ? `Download ${title.title}` : 'Download'}>
      <div className="flex flex-col gap-4">
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
        {!options && !error && (
          <div aria-busy="true" className="bg-surface-2 h-40 animate-pulse rounded-2xl" />
        )}
        {title?.kind === 'series' && (
          <label className="flex flex-col gap-1 text-sm font-medium">
            Episode
            <select
              value={episode ?? ''}
              onChange={(e) => setEpisode(e.target.value)}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
            >
              {title.seasons.flatMap((s) =>
                s.episodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    S{s.number} E{ep.number} · {ep.title}
                  </option>
                )),
              )}
            </select>
          </label>
        )}
        {options && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Quality</legend>
            {options.map((o) => (
              <label
                key={o.height}
                className="bg-surface-2 flex min-h-11 items-center gap-3 rounded-xl px-3 py-2"
              >
                <input
                  type="radio"
                  name="quality"
                  checked={height === o.height}
                  onChange={() => setHeight(o.height)}
                  className="accent-accent size-5"
                />
                <span className="flex-1">{o.label}</span>
                <span className="text-text-2 text-sm tabular-nums">
                  about {formatBytes(o.size_bytes)}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          disabled={busy || !options || height === null}
          onClick={() => void start()}
          className="bg-accent hover:bg-accent-hover min-h-12 rounded-full font-semibold disabled:opacity-50"
        >
          Download
        </button>
      </div>
    </Dialog>
  )
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex min-h-11 items-start gap-3 py-1">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-accent mt-0.5 size-5"
      />
      <span>
        <span className="block font-medium">{label}</span>
        <span className="text-text-2 block text-sm">{hint}</span>
      </span>
    </label>
  )
}

function Prefs() {
  const prefs = useDownloads((s) => s.prefs)
  const setPrefs = useDownloads((s) => s.setPrefs)
  const change = (c: Parameters<typeof setPrefs>[0]) => {
    setPrefs(c)
    pump()
  }
  const hours = Array.from({ length: 24 }, (_, h) => h)
  return (
    <section
      aria-labelledby="dl-settings"
      className="bg-surface flex flex-col gap-1 rounded-3xl p-4"
    >
      <h2 id="dl-settings" className="font-display mb-1 text-lg font-semibold">
        Download settings
      </h2>
      <Toggle
        label="Wi-Fi only"
        hint="Downloads wait until you’re on Wi-Fi."
        checked={prefs.wifi_only}
        onChange={(v) => change({ wifi_only: v })}
      />
      <Toggle
        label="Download at night"
        hint={`Downloads run only in the hours you choose, while ${BRAND_NAME} is open.`}
        checked={prefs.night}
        onChange={(v) => change({ night: v })}
      />
      {prefs.night && (
        <div className="flex flex-wrap items-center gap-2 pl-8 text-sm">
          <label className="flex items-center gap-2">
            From
            <select
              value={prefs.night_start}
              onChange={(e) => change({ night_start: Number(e.target.value) })}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-2"
            >
              {hours.map((h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            to
            <select
              value={prefs.night_end}
              onChange={(e) => change({ night_end: Number(e.target.value) })}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-2"
            >
              {hours.map((h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <Toggle
        label="Smart downloads: next episode"
        hint="When you finish a downloaded episode, the next one downloads."
        checked={prefs.smart_next}
        onChange={(v) => change({ smart_next: v })}
      />
      <Toggle
        label="Smart downloads: remove watched"
        hint="Finished downloads are deleted to free space."
        checked={prefs.smart_remove_watched}
        onChange={(v) => change({ smart_remove_watched: v })}
      />
    </section>
  )
}

function StorageMeter({ items }: { items: DownloadItem[] }) {
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null)
  const used = items.reduce((n, i) => n + i.bytes_done, 0)
  useEffect(() => {
    if (!navigator.storage?.estimate) return
    void navigator.storage
      .estimate()
      .then((e) => setEstimate({ usage: e.usage ?? 0, quota: e.quota ?? 0 }))
  }, [used])
  const share =
    estimate && estimate.quota ? Math.min(100, (estimate.usage / estimate.quota) * 100) : 0
  return (
    <section aria-label="Storage" className="flex flex-col gap-2">
      <div className="flex justify-between text-sm">
        <span>Downloads use {formatBytes(used)}</span>
        {estimate && estimate.quota > 0 && (
          <span className="text-text-2">
            {formatBytes(Math.max(0, estimate.quota - estimate.usage))} free for this app
          </span>
        )}
      </div>
      <div
        role="meter"
        aria-label="Storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share)}
        className="h-2 overflow-hidden rounded-full bg-white/10"
      >
        <div className="bg-gold h-full" style={{ width: `${Math.max(share, used ? 1 : 0)}%` }} />
      </div>
    </section>
  )
}

/** Downloads (spec 8.13): queue, progress, settings, storage, expiry and offline play. */
export function DownloadsView() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const { info } = useSession()
  const online = useOnlineStatus()
  const userId = info.user?.id ?? null
  const allItems = useDownloads((s) => s.items)
  const items = useMemo(() => allItems.filter((i) => i.user_id === userId), [allItems, userId])
  const entries = useProgress((s) => s.entries)
  const record = useProgress((s) => s.record)
  const [now, setNow] = useState(() => Date.now())
  const [message, setMessage] = useState<string | null>(null)
  const [playing, setPlaying] = useState<{
    item: DownloadItem
    session: PlaybackSession
    url: string
  } | null>(null)
  const add = params.get('add')

  useEffect(() => {
    rehydrateDownloads()
    rehydrateProgress()
  }, [])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    if (!userId) return
    pump(userId)
    return watchConditions()
  }, [userId])

  // Licences deleted on the server (another device, account changes) go from this device too.
  useEffect(() => {
    if (!userId || !online) return
    const ac = new AbortController()
    downloadsApi
      .list(ac.signal)
      .then(({ items: server }) => {
        const ids = new Set(server.map((l) => l.id))
        for (const i of useDownloads.getState().items) {
          if (i.user_id === userId && !ids.has(i.licence.id)) void removeDownload(i.licence.id)
        }
      })
      .catch(() => undefined)
    return () => ac.abort()
  }, [userId, online])

  const remove = useCallback(async (item: DownloadItem) => {
    await removeDownload(item.licence.id)
    await downloadsApi.remove(item.licence.id).catch(() => undefined)
  }, [])

  // Smart downloads: watched episodes hand over to the next one, and can be deleted.
  const prefs = useDownloads((s) => s.prefs)
  useEffect(() => {
    if (!userId || !online) return
    for (const item of items) {
      if (item.state !== 'done') continue
      const p = progressFor(entries, item.licence.title.id, item.licence.episode?.id ?? null)
      if (!p?.finished) continue
      const next = item.licence.next_episode
      if (prefs.smart_next && next && !items.some((i) => i.licence.episode?.id === next.id)) {
        downloadsApi
          .create({
            title_id: item.licence.title.id,
            episode_id: next.id,
            height: item.licence.height,
          })
          .then((l) => enqueue(l, userId))
          .catch(() => undefined)
      }
      if (prefs.smart_remove_watched) void remove(item)
    }
  }, [entries, items, prefs.smart_next, prefs.smart_remove_watched, userId, online, remove])

  const play = (item: DownloadItem) => {
    const master = offlineMaster(item.licence, window.location.origin)
    const url = URL.createObjectURL(new Blob([master], { type: 'application/vnd.apple.mpegurl' }))
    setPlaying({ item, session: offlineSession(item, url), url })
  }
  const closePlayer = () => {
    if (playing) URL.revokeObjectURL(playing.url)
    setPlaying(null)
  }
  const renew = async (item: DownloadItem) => {
    try {
      const l = await downloadsApi.renew(item.licence.id)
      useDownloads.getState().patch(item.licence.id, { licence: l })
      setMessage('Renewed for 30 more days')
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not renew. Try again online.')
    }
  }
  const closeAdd = () => router.replace(pathname, { scroll: false })

  if (playing) {
    const { item, session } = playing
    const saved = progressFor(entries, item.licence.title.id, item.licence.episode?.id ?? null)
    return (
      <div className="fixed inset-0 z-50 bg-black">
        <Suspense fallback={<div aria-busy="true" className="h-dvh bg-black" />}>
          <Player
            session={session}
            startAt={saved && !saved.finished ? saved.position_sec : 0}
            heading={item.licence.title.title}
            subheading={
              item.licence.episode
                ? `${episodeLabel(item.licence.episode)} · ${item.licence.episode.title}`
                : 'Downloaded'
            }
            backHref="/offline"
            onBack={closePlayer}
            onProgress={(position, duration) =>
              record({
                title_id: session.title_id,
                slug: session.slug,
                kind: session.kind,
                episode: session.episode,
                next_episode: session.next_episode,
                position_sec: position,
                duration_sec: duration,
                credits_start: session.markers.credits_start,
              })
            }
            onExpired={closePlayer}
            onNext={null}
          />
        </Suspense>
      </div>
    )
  }

  const watched = items.filter(
    (i) => progressFor(entries, i.licence.title.id, i.licence.episode?.id ?? null)?.finished,
  )
  const btn =
    'border-border inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium hover:bg-white/10 disabled:opacity-50'

  return (
    <div className="page-gutter mx-auto flex max-w-5xl flex-col gap-6 pt-(--nav-height) pb-16">
      <header className="flex flex-col gap-2 pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">Downloads</h1>
        <p className="text-text-2 max-w-2xl">
          Watch without a connection. Downloads stay on this device and expire after 30 days unless
          you renew them.
        </p>
      </header>
      <SignInGate
        next={add ? `${pathname}?add=${add}` : pathname}
        title="Download with an account"
        description="Downloads are for accounts. Create a free account or sign in to save titles to this device."
      >
        {!online && (
          <p role="status" className="bg-surface rounded-2xl p-3 text-sm">
            You’re offline. Downloaded titles still play.
          </p>
        )}
        {message && (
          <p role="status" className="text-text-2 text-sm">
            {message}
          </p>
        )}
        <StorageMeter items={items} />
        {items.length === 0 ? (
          <div className="bg-surface flex flex-col items-start gap-3 rounded-3xl p-6">
            <p className="font-semibold">Nothing downloaded yet</p>
            <p className="text-text-2 text-sm">
              Look for Download on a title’s page. Only titles whose rights allow downloads show it.
            </p>
            <Link
              href="/home"
              className="bg-accent inline-flex min-h-11 items-center rounded-full px-5 text-sm font-semibold"
            >
              Find something to watch
            </Link>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!watched.length}
                onClick={() => void Promise.all(watched.map(remove))}
                className={btn}
              >
                Delete watched ({watched.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Delete every download on this device?'))
                    void Promise.all(items.map(remove))
                }}
                className={btn}
              >
                Delete all
              </button>
            </div>
            <ul aria-label="Downloaded titles" className="flex flex-col gap-3">
              {items.map((item) => {
                const l = item.licence
                const expired = isExpired(item, now)
                const pct = item.files_total
                  ? Math.round((item.files_done / item.files_total) * 100)
                  : 0
                const name = l.episode
                  ? `${l.title.title}, ${episodeLabel(l.episode)}`
                  : l.title.title
                return (
                  <li
                    key={l.id}
                    aria-label={name}
                    className="bg-surface flex flex-wrap items-center gap-3 rounded-2xl p-3"
                  >
                    <div className="w-24 shrink-0 overflow-hidden rounded-xl">
                      <ArtImage
                        seed={artSeed(l.title)}
                        aspect="backdrop"
                        sizes="96px"
                        decorative
                        className="h-auto w-full"
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <p className="truncate font-semibold">{name}</p>
                      <p className="text-text-2 text-sm">
                        {l.height}p · {STATE_LABEL[item.state]}
                        {item.state === 'done' ? ` · ${formatBytes(item.bytes_done)}` : ''} ·{' '}
                        <span className={expired ? 'text-accent-text' : ''}>
                          {expiresIn(l.expires_at, Math.max(now, Date.parse(l.created_at)))}
                        </span>
                      </p>
                      {item.state !== 'done' && (
                        <div
                          role="progressbar"
                          aria-label={`${name} download`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={pct}
                          className="h-1.5 overflow-hidden rounded-full bg-white/10"
                        >
                          <div className="bg-accent h-full" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                      {item.error && <p className="text-accent-text text-sm">{item.error}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {item.state === 'done' && !expired && (
                        <button
                          type="button"
                          onClick={() => play(item)}
                          className="bg-accent min-h-11 rounded-full px-5 text-sm font-semibold"
                        >
                          Play
                        </button>
                      )}
                      {expired && (
                        <button
                          type="button"
                          disabled={!online}
                          onClick={() => void renew(item)}
                          className={btn}
                        >
                          Renew
                        </button>
                      )}
                      {item.state === 'downloading' && (
                        <button type="button" onClick={() => pause(l.id)} className={btn}>
                          Pause
                        </button>
                      )}
                      {(item.state === 'paused' || item.state === 'error') && (
                        <button type="button" onClick={() => resume(l.id)} className={btn}>
                          {item.state === 'error' ? 'Retry' : 'Resume'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void remove(item)}
                        aria-label={`Delete ${name}`}
                        className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}
        <Prefs />
        {add && userId && <AddDialog slug={add} userId={userId} onClose={closeAdd} />}
      </SignInGate>
    </div>
  )
}

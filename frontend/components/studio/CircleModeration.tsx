'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { CircleQueueItem } from '@/lib/api/types'
import { formatClock } from '@/lib/player/time'

import { btn, errorText, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

type State = 'open' | 'held' | 'hidden'
const STATES: { value: State; label: string }[] = [
  { value: 'open', label: 'Reported' },
  { value: 'held', label: 'Held for review' },
  { value: 'hidden', label: 'Hidden' },
]
const BAN_DAYS = [1, 7, 30]

/**
 * Movie Circle comments that people reported (D-077): hide one from every circle, restore it,
 * or dismiss the reports; pause an author's posting for a while. Every action is audit-logged
 * by the API. Moderators see display names only, never email addresses.
 */
export function CircleModeration() {
  const [state, setState] = useState<State>('open')
  const queue = useLoad(() => studioApi.circleQueue(state), `circles-${state}`)
  const bans = useLoad(() => studioApi.circleBans(), 'circle-bans')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const act = async (item: CircleQueueItem, action: 'hide' | 'restore' | 'dismiss') => {
    setError(null)
    setDone(null)
    try {
      await studioApi.moderateComment(item.id, action)
      queue.reload()
      setDone(
        action === 'hide'
          ? 'Hidden from every circle.'
          : action === 'restore'
            ? 'Restored.'
            : 'Reports dismissed.',
      )
    } catch (err) {
      setError(errorText(err))
    }
  }
  const ban = async (item: CircleQueueItem, days: number) => {
    setError(null)
    setDone(null)
    try {
      const b = await studioApi.banAuthor(item.id, days, 'Circle rules: reported comment')
      bans.reload()
      setDone(`${b.name} can’t post until ${new Date(b.until).toLocaleDateString('en-GB')}.`)
    } catch (err) {
      setError(errorText(err))
    }
  }
  const lift = async (id: string) => {
    setError(null)
    try {
      await studioApi.liftBan(id)
      bans.reload()
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <section aria-labelledby="circle-mod" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="circle-mod" className="font-display text-lg font-bold">
          Movie Circles
        </h2>
        <label className="ml-auto text-sm">
          <span className="sr-only">Show</span>
          <select
            value={state}
            onChange={(e) => setState(e.target.value as State)}
            className={input}
          >
            {STATES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}
      {queue.error ? (
        <LoadError message={queue.error} onRetry={queue.reload} />
      ) : !queue.data ? (
        <Loading />
      ) : queue.data.items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">Nothing here. Circles are calm.</p>
      ) : (
        <ul aria-label="Circle comments" className="flex flex-col gap-2">
          {queue.data.items.map((c) => (
            <li key={c.id} className="bg-surface flex flex-col gap-2 rounded-2xl p-4">
              <p className="text-text-2 text-sm">
                {c.title_name} ·{' '}
                {c.thread === 'after_credits' ? 'After the credits' : formatClock(c.movie_time_sec)}{' '}
                · {c.author_name} · {c.status}
              </p>
              <blockquote className="border-border border-l-2 pl-3 break-words">
                {c.spoiler && <span className="text-gold-text mr-2 text-xs">Spoiler</span>}
                {c.text}
              </blockquote>
              {c.reports.length > 0 && (
                <p className="text-sm">
                  Reports: {c.reports.map((r) => `${r.reason} ×${r.count}`).join(', ')}
                </p>
              )}
              {c.notes.map((n, i) => (
                <p key={i} className="text-text-2 text-sm">
                  “{n}”
                </p>
              ))}
              <div className="flex flex-wrap gap-2">
                {c.status !== 'hidden' ? (
                  <button type="button" onClick={() => void act(c, 'hide')} className={primary}>
                    Hide
                  </button>
                ) : (
                  <button type="button" onClick={() => void act(c, 'restore')} className={btn}>
                    Restore
                  </button>
                )}
                {c.status !== 'hidden' && (
                  <button type="button" onClick={() => void act(c, 'dismiss')} className={btn}>
                    {c.status === 'held' ? 'Keep and restore' : 'Dismiss reports'}
                  </button>
                )}
                {BAN_DAYS.map((d) => (
                  <button key={d} type="button" onClick={() => void ban(c, d)} className={btn}>
                    Pause posting {d} {d === 1 ? 'day' : 'days'}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-2 font-semibold">Paused authors</h3>
      {bans.error ? (
        <LoadError message={bans.error} onRetry={bans.reload} />
      ) : !bans.data ? (
        <Loading />
      ) : bans.data.items.length === 0 ? (
        <p className="text-text-2 text-sm">No one is paused.</p>
      ) : (
        <ul aria-label="Paused authors" className="flex flex-col gap-2">
          {bans.data.items.map((b) => (
            <li key={b.id} className="bg-surface flex flex-wrap items-center gap-3 rounded-2xl p-3">
              <span className="font-medium">{b.name}</span>
              <span className="text-text-2 text-sm">
                until {new Date(b.until).toLocaleString('en-GB')} · {b.reason}
              </span>
              <button type="button" onClick={() => void lift(b.id)} className={`${btn} ml-auto`}>
                Lift
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

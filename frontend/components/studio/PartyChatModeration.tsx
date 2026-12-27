'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { PartyQueueItem } from '@/lib/api/types'

import { btn, errorText, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

type State = 'open' | 'held' | 'hidden'
const STATES: { value: State; label: string }[] = [
  { value: 'open', label: 'Reported' },
  { value: 'held', label: 'Held for review' },
  { value: 'hidden', label: 'Hidden' },
]
const BAN_DAYS = [1, 7, 30]

/**
 * Party chat messages that someone in the room reported (D-084): hide one for good, restore
 * it, or dismiss the reports; pause the author's posting (the same pause as Movie Circles).
 * Party rooms are private: moderators see only the reported message, the film and the author's
 * display name, never the rest of the chat or who was there. Every action is audit-logged.
 */
export function PartyChatModeration() {
  const [state, setState] = useState<State>('open')
  const queue = useLoad(() => studioApi.partyQueue(state), `party-chat-${state}`)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const act = async (item: PartyQueueItem, action: 'hide' | 'restore' | 'dismiss') => {
    setError(null)
    setDone(null)
    try {
      await studioApi.moderatePartyMessage(item.id, action)
      queue.reload()
      setDone(
        action === 'hide'
          ? 'Hidden from the party chat.'
          : action === 'restore'
            ? 'Restored.'
            : 'Reports dismissed.',
      )
    } catch (err) {
      setError(errorText(err))
    }
  }
  const ban = async (item: PartyQueueItem, days: number) => {
    setError(null)
    setDone(null)
    try {
      const b = await studioApi.banAuthor(item.id, days, 'Party chat: reported message')
      setDone(
        `${b.name} can’t post until ${new Date(b.until).toLocaleDateString('en-GB')}. They show under Paused authors.`,
      )
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <section aria-labelledby="party-mod" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="party-mod" className="font-display text-lg font-bold">
          Party chat
        </h2>
        <label className="ml-auto text-sm">
          <span className="sr-only">Show party chat</span>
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
      <p className="text-text-2 text-sm">
        Only messages someone in the room reported. Pausing an author covers Movie Circles and party
        chat.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}
      {queue.error ? (
        <LoadError message={queue.error} onRetry={queue.reload} />
      ) : !queue.data ? (
        <Loading />
      ) : queue.data.items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">Nothing here. Parties are calm.</p>
      ) : (
        <ul aria-label="Party chat messages" className="flex flex-col gap-2">
          {queue.data.items.map((m) => (
            <li key={m.id} className="bg-surface flex flex-col gap-2 rounded-2xl p-4">
              <p className="text-text-2 text-sm">
                Watch party · {m.title_name} · {m.author_name} · {m.status}
              </p>
              <blockquote className="border-border border-l-2 pl-3 break-words">
                {m.text}
              </blockquote>
              {m.reports.length > 0 && (
                <p className="text-sm">
                  Reports: {m.reports.map((r) => `${r.reason} ×${r.count}`).join(', ')}
                </p>
              )}
              {m.notes.map((n, i) => (
                <p key={i} className="text-text-2 text-sm">
                  “{n}”
                </p>
              ))}
              <div className="flex flex-wrap gap-2">
                {m.status !== 'hidden' ? (
                  <button type="button" onClick={() => void act(m, 'hide')} className={primary}>
                    Hide
                  </button>
                ) : (
                  <button type="button" onClick={() => void act(m, 'restore')} className={btn}>
                    Restore
                  </button>
                )}
                {m.status !== 'hidden' && (
                  <button type="button" onClick={() => void act(m, 'dismiss')} className={btn}>
                    {m.status === 'held' ? 'Keep and restore' : 'Dismiss reports'}
                  </button>
                )}
                {m.author_ref &&
                  BAN_DAYS.map((d) => (
                    <button key={d} type="button" onClick={() => void ban(m, d)} className={btn}>
                      Pause posting {d} {d === 1 ? 'day' : 'days'}
                    </button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

'use client'

import { useEffect, useId, useState } from 'react'

import { api } from '@/lib/api/client'
import type { TitleSummary } from '@/lib/api/types'

/** A small title finder for movie cards, the group watchlist and group parties. */
export function TitleSearch({
  label,
  onPick,
  action,
}: {
  label: string
  onPick: (t: TitleSummary) => void
  action: string
}) {
  const id = useId()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<TitleSummary[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    const query = q.trim()
    if (query.length < 2) return
    const ac = new AbortController()
    const timer = setTimeout(() => {
      api
        .search(query, 6, ac.signal)
        .then((r) => {
          setHits(r.items.flatMap((h) => (h.type === 'title' ? [h.title] : [])))
          setError(false)
        })
        .catch(() => !ac.signal.aborted && setError(true))
    }, 200)
    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [q])
  const shown = q.trim().length < 2 ? [] : hits
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search titles"
        className="bg-surface-2 border-border min-h-11 rounded-xl border px-3"
      />
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          Search did not load. Try again.
        </p>
      )}
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1">
          {shown.map((t) => (
            <li key={t.id} className="flex items-center gap-2">
              <span className="flex-1 truncate text-sm">
                {t.title} <span className="text-muted">· {t.year}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  onPick(t)
                  setQ('')
                }}
                aria-label={`${action} ${t.title}`}
                className="border-border min-h-11 rounded-full border px-3 text-sm hover:bg-white/10"
              >
                {action}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

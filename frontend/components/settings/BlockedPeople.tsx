'use client'

import { useEffect, useState } from 'react'

import { circlesApi } from '@/lib/api/circles'
import { ApiError } from '@/lib/api/client'
import type { BlockedPerson } from '@/lib/api/types'

/** People this account blocked in Movie Circles (D-077); their comments never show. */
export default function BlockedPeople() {
  const [items, setItems] = useState<BlockedPerson[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    circlesApi.blocks(ac.signal).then(
      (r) => setItems(r.items),
      (err: unknown) => {
        if (!ac.signal.aborted) setError(err instanceof ApiError ? err.message : 'Could not load.')
      },
    )
    return () => ac.abort()
  }, [])
  const unblock = async (b: BlockedPerson) => {
    setError(null)
    try {
      await circlesApi.unblock(b.id)
      setItems((list) => list?.filter((x) => x.id !== b.id) ?? null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not unblock. Try again.')
    }
  }
  if (error)
    return (
      <p role="alert" className="text-sm">
        {error}
      </p>
    )
  if (!items) return <p className="text-text-2 text-sm">Loading…</p>
  if (!items.length) return <p className="text-text-2 text-sm">You haven’t blocked anyone.</p>
  return (
    <ul aria-label="Blocked people" className="flex flex-col gap-2">
      {items.map((b) => (
        <li key={b.id} className="flex items-center gap-3">
          <span className="text-sm">{b.name}</span>
          <button
            type="button"
            onClick={() => void unblock(b)}
            className="border-border ml-auto min-h-11 rounded-full border px-4 text-sm"
          >
            Unblock
          </button>
        </li>
      ))}
    </ul>
  )
}

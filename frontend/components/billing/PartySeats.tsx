'use client'

import { useEffect, useState } from 'react'

import { billingApi, naira } from '@/lib/api/billing'
import type { Party, PremiereAccess } from '@/lib/api/types'

import { useCheckout } from './checkout'

/**
 * A premiere in a party (D-112): each member needs a ticket; the host may buy seats for the
 * group instead, which members take as they press play. The API counts the seats.
 */
export default function PartySeats({ party, onRetry }: { party: Party; onRetry: () => void }) {
  const [access, setAccess] = useState<PremiereAccess | null>(null)
  const others = Math.max(1, party.members.length - 1)
  const [seats, setSeats] = useState(party.members.length)
  const back = `/parties/${party.id}`
  const own = useCheckout(back)
  const group = useCheckout(back)

  useEffect(() => {
    let live = true
    billingApi.premiereAccess(party.title.slug, party.id).then(
      (a) => live && setAccess(a),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [party.title.slug, party.id])

  const p = access?.premiere
  if (!access || !p || p.state !== 'live') return null
  const host = party.role === 'host'
  const error = own.error ?? group.error
  return (
    <div className="flex flex-col items-center gap-3" data-testid="party-seats">
      {access.party_seats_left ? (
        <button
          type="button"
          onClick={onRetry}
          className="bg-accent min-h-11 rounded-full px-5 font-semibold"
        >
          Take one of {access.party_seats_left} seats the host bought
        </button>
      ) : null}
      {access.can_buy && (
        <button
          type="button"
          disabled={own.busy}
          onClick={() => void own.start({ item: 'ticket', title: party.title.slug })}
          className="bg-accent min-h-11 rounded-full px-5 font-semibold disabled:opacity-70"
        >
          {own.busy ? 'Opening checkout…' : `My ticket · ${naira(p.price_kobo)}`}
        </button>
      )}
      {host && (
        <div className="bg-surface flex flex-col items-center gap-2 rounded-2xl p-3">
          <label className="flex items-center gap-2 text-sm">
            Seats for the group
            <input
              type="number"
              min={1}
              max={50}
              value={seats}
              onChange={(e) => setSeats(Math.min(50, Math.max(1, Number(e.target.value) || 1)))}
              className="bg-surface-2 border-border min-h-11 w-20 rounded-lg border px-2"
            />
          </label>
          <p className="text-muted text-xs">
            {party.members.length} in the party now ({others} besides you). VAT included.
          </p>
          <button
            type="button"
            disabled={group.busy}
            onClick={() =>
              void group.start({
                item: 'party_tickets',
                title: party.title.slug,
                party_id: party.id,
                seats,
              })
            }
            className="border-gold text-gold-text min-h-11 rounded-full border px-5 font-semibold disabled:opacity-70"
          >
            {group.busy
              ? 'Opening checkout…'
              : `Buy ${seats} seats · ${naira(p.price_kobo * seats)}`}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
    </div>
  )
}

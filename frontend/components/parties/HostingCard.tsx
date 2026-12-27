'use client'

import Link from 'next/link'
import { useId, useState } from 'react'

import { PartyTicket } from '@/components/3d/PartyTicket'
import { MotionRoot } from '@/components/motion/MotionRoot'
import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { type PartySettingsPatch, socialApi } from '@/lib/api/social'
import type { Party } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { countdown, partyWhen } from '@/lib/party/format'

import { InviteMore } from './InviteMore'

function localInputValue(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function Switch({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-accent size-5"
      />
    </label>
  )
}

/** The host's view of a party: the 3D ticket with the code, controls and join requests. */
export function HostingCard({
  party,
  onChange,
}: {
  party: Party
  onChange: (p: Party | null) => void
}) {
  const timeId = useId()
  const transferId = useId()
  const [error, setError] = useState<string | null>(null)
  const [time, setTime] = useState(() => localInputValue(party.starts_at))
  const [confirmEnd, setConfirmEnd] = useState(false)

  const run = async (fn: () => Promise<Party>) => {
    setError(null)
    try {
      onChange(await fn())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    }
  }
  const patch = (body: PartySettingsPatch) => run(() => socialApi.updateParty(party.id, body))
  const joinUrl =
    typeof window === 'undefined'
      ? `/parties?code=${party.code ?? ''}`
      : `${window.location.origin}/parties?code=${encodeURIComponent(party.code ?? '')}`
  const live = party.status === 'live'

  return (
    <article
      aria-label={`Hosting ${party.title.title}`}
      className="flex flex-col gap-4 lg:flex-row lg:items-start"
    >
      <MotionRoot>
        <PartyTicket
          seed={artSeed(party.title)}
          code={party.code ?? ''}
          startsAt={live ? 'Live now' : partyWhen(party.starts_at)}
          joinUrl={joinUrl}
          onRegenerate={() => void run(() => socialApi.regenerateCode(party.id))}
          back={
            <div className="flex flex-col gap-1">
              <p className="text-text-2 text-xs">
                Code works until the party ends
                {party.code_expires_at ? ` (${partyWhen(party.code_expires_at)})` : ''}.
              </p>
              <Switch
                label="Lock party"
                checked={party.locked}
                onChange={(v) => void patch({ locked: v })}
              />
              <Switch
                label="Approve code joins"
                checked={party.approve_code_joins}
                onChange={(v) => void patch({ approve_code_joins: v })}
              />
              <Switch
                label="Everyone can control playback"
                checked={party.shared_control}
                onChange={(v) => void patch({ shared_control: v })}
              />
              {!live && (
                <div className="flex flex-col gap-1.5 py-1">
                  <label htmlFor={timeId} className="text-sm">
                    Change time
                  </label>
                  <div className="flex gap-2">
                    <input
                      id={timeId}
                      type="datetime-local"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      className="bg-surface-2 border-border min-h-11 min-w-0 flex-1 rounded-xl border px-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => void patch({ starts_at: new Date(time).toISOString() })}
                      className="bg-surface-2 min-h-11 rounded-full px-3 text-sm font-semibold"
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}
              {party.members.length > 0 && (
                <div className="flex flex-col gap-1.5 py-1">
                  <label htmlFor={transferId} className="text-sm">
                    Transfer host
                  </label>
                  <select
                    id={transferId}
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value)
                        void run(() => socialApi.transfer(party.id, e.target.value))
                    }}
                    className="bg-surface-2 border-border min-h-11 rounded-xl border px-2 text-sm"
                  >
                    <option value="">Choose someone</option>
                    {party.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {confirmEnd ? (
                <div className="flex flex-wrap items-center gap-2 py-1">
                  <span className="text-sm">
                    {live ? 'End for everyone?' : 'Cancel the party?'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void run(() => (live ? socialApi.end(party.id) : socialApi.cancel(party.id)))
                    }
                    className="bg-accent min-h-11 rounded-full px-4 text-sm font-semibold"
                  >
                    {live ? 'End party' : 'Cancel party'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmEnd(false)}
                    className="min-h-11 rounded-full px-3 text-sm"
                  >
                    Keep it
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmEnd(true)}
                  className="text-accent-text min-h-11 self-start text-sm font-semibold"
                >
                  {live ? 'End party' : 'Cancel party'}
                </button>
              )}
            </div>
          }
        />
      </MotionRoot>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-text-2 text-sm" aria-live="polite">
          {live ? 'Live now' : countdown(party.starts_at)} · {party.members.length} joined
          {party.invited.length ? ` · ${party.invited.length} invited` : ''}
          {party.locked ? ' · Locked' : ''}
        </p>
        {party.requests.length > 0 && (
          <section aria-label="Waiting to join" className="bg-surface rounded-2xl p-4">
            <h3 className="font-semibold">Waiting to join</h3>
            <ul className="mt-2 flex flex-col gap-2">
              {party.requests.map((r) => (
                <li key={r.id} className="flex items-center gap-3">
                  <PersonAvatar person={r} />
                  <span className="flex-1 font-medium">{r.name}</span>
                  <button
                    type="button"
                    onClick={() => void run(() => socialApi.answerRequest(party.id, r.id, true))}
                    className="bg-accent min-h-11 rounded-full px-4 text-sm font-semibold"
                  >
                    Let in
                  </button>
                  <button
                    type="button"
                    onClick={() => void run(() => socialApi.answerRequest(party.id, r.id, false))}
                    className="border-border min-h-11 rounded-full border px-4 text-sm"
                  >
                    Decline
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
        <InviteMore party={party} onChange={onChange} />
        <Link
          href={`/parties/${party.id}`}
          className="bg-accent hover:bg-accent-hover inline-flex min-h-12 items-center justify-center self-start rounded-full px-6 font-semibold"
        >
          {live ? 'Open the room' : 'Open the lobby'}
        </Link>
      </div>
    </article>
  )
}

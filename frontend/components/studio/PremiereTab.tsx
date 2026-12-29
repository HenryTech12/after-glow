'use client'

import { useState } from 'react'

import { billingApi, naira } from '@/lib/api/billing'
import type { Premiere, StudioTitle } from '@/lib/api/types'

import { btn, errorText, Field, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

const toLocal = (iso: string) => {
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const inDays = (days: number) => toLocal(new Date(Date.now() + days * 86400000).toISOString())

/**
 * A title's premiere (D-112): while it runs, everyone needs a ticket (Premium doesn't include
 * premieres). Once tickets are sold the window can only grow, which the API enforces.
 */
export default function PremiereTab({ t }: { t: StudioTitle }) {
  // Wrapped so "no premiere" (null) is told apart from "not loaded yet".
  const current = useLoad<{ p: Premiere | null }>(
    () => billingApi.premiere(t.id).then((p) => ({ p })),
    t.id,
  )
  if (current.error) return <LoadError message={current.error} onRetry={current.reload} />
  if (!current.data) return <Loading />
  const p = current.data.p
  return (
    <PremiereForm
      key={p ? `${p.starts_at}|${p.ends_at}|${p.price_kobo}|${p.access_hours}` : 'none'}
      t={t}
      p={p}
      onSaved={(next) => current.set({ p: next })}
      reload={current.reload}
    />
  )
}

function PremiereForm({
  t,
  p,
  onSaved,
  reload,
}: {
  t: StudioTitle
  p: Premiere | null
  onSaved: (p: Premiere | null) => void
  reload: () => void
}) {
  const [starts, setStarts] = useState(p ? toLocal(p.starts_at) : inDays(7))
  const [ends, setEnds] = useState(p ? toLocal(p.ends_at) : inDays(21))
  const [price, setPrice] = useState(p ? String(p.price_kobo / 100) : '1000')
  const [hours, setHours] = useState(String(p?.access_hours ?? 48))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const save = async () => {
    const kobo = Math.round(Number(price) * 100)
    if (!Number.isFinite(kobo) || kobo < 10_000) {
      setMsg({ kind: 'error', text: 'The price must be at least ₦100.' })
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      const saved = await billingApi.setPremiere(t.id, {
        starts_at: new Date(starts).toISOString(),
        ends_at: new Date(ends).toISOString(),
        price_kobo: kobo,
        access_hours: Math.max(1, Math.min(336, Number(hours) || 48)),
      })
      onSaved(saved)
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!window.confirm(`Remove the premiere for ${t.title}? It plays as usual afterwards.`)) return
    setBusy(true)
    try {
      await billingApi.removePremiere(t.id)
      onSaved(null)
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
      setBusy(false)
      reload()
    }
  }
  return (
    <form
      aria-label="Premiere"
      className="bg-surface grid gap-3 rounded-2xl p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <p className="text-text-2 text-sm sm:col-span-2">
        {p
          ? `${p.state === 'live' ? 'Running now' : p.state === 'upcoming' ? 'Coming up' : 'Over'} · tickets ${naira(p.price_kobo)} (VAT ${naira(p.vat_kobo)} included) · ${p.access_hours} h each.`
          : 'No premiere. During one, every viewer needs a ticket; a party host can buy seats for the group.'}
      </p>
      <Field label="Opens">
        <input
          className={input}
          type="datetime-local"
          required
          value={starts}
          onChange={(e) => setStarts(e.target.value)}
        />
      </Field>
      <Field label="Closes" hint="After this the title plays as usual.">
        <input
          className={input}
          type="datetime-local"
          required
          value={ends}
          onChange={(e) => setEnds(e.target.value)}
        />
      </Field>
      <Field label="Ticket price (₦, VAT included)">
        <input
          className={input}
          inputMode="decimal"
          required
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
      </Field>
      <Field label="Each ticket lasts (hours)" hint="1 to 336.">
        <input
          className={input}
          type="number"
          min={1}
          max={336}
          required
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        />
      </Field>
      {msg && (
        <div className="sm:col-span-2">
          <Notice kind={msg.kind}>{msg.text}</Notice>
        </div>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className={primary} disabled={busy}>
          {busy ? 'Saving…' : p ? 'Save premiere' : 'Set up premiere'}
        </button>
        {p && (
          <button type="button" className={btn} disabled={busy} onClick={() => void remove()}>
            Remove premiere
          </button>
        )}
      </div>
    </form>
  )
}

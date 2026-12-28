'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'

import { SignInGate } from '@/components/social/SignInGate'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState, ErrorState } from '@/components/ui/States'
import { requestsApi } from '@/lib/api/requests'
import type { FilmRequest } from '@/lib/api/types'

import { RequestForm, RequestTitle } from './RequestForm'

const STATUS: Record<FilmRequest['status'], { label: string; tone: string; detail: string }> = {
  open: {
    label: 'Asked',
    tone: 'text-text-2 border-border',
    detail: 'Our team sees how many people want it.',
  },
  linked: {
    label: 'On its way',
    tone: 'text-gold-text border-[var(--gold)]',
    detail: 'We’re working on it. We’ll tell you when it arrives.',
  },
  arrived: { label: 'Arrived', tone: 'text-accent-text border-[var(--accent)]', detail: '' },
  declined: { label: 'Not planned', tone: 'text-muted border-border', detail: '' },
}

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Row({ r, onChanged }: { r: FilmRequest; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const withdraw = () => {
    setBusy(true)
    setFailed(false)
    requestsApi.withdraw(r.id).then(onChanged, () => {
      setBusy(false)
      setFailed(true)
    })
  }
  const s = STATUS[r.status]
  return (
    <li className="bg-surface flex flex-col gap-2 rounded-2xl p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="font-semibold">
          {r.title_text}
          {r.year ? <span className="text-muted font-normal"> ({r.year})</span> : null}
        </p>
        <p className="text-muted text-sm">Asked {date(r.created_at)}</p>
        {r.note ? <p className="text-text-2 mt-1 text-sm">“{r.note}”</p> : null}
        <p className="text-text-2 mt-1 text-sm">
          {r.status === 'declined' ? r.decline_reason || 'Not planned for now.' : s.detail}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${s.tone}`}>
          {s.label}
        </span>
        {r.status === 'arrived' && r.title ? (
          <Link
            href={`/title/${r.title.slug}`}
            className="bg-accent hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-5 font-semibold"
          >
            Watch {r.title.title}
          </Link>
        ) : (
          <button
            type="button"
            onClick={withdraw}
            disabled={busy}
            className="text-text-2 hover:text-text min-h-11 px-3 text-sm font-semibold disabled:opacity-60"
            aria-label={`Withdraw request for ${r.title_text}`}
          >
            {busy ? 'Withdrawing…' : 'Withdraw'}
          </button>
        )}
      </div>
      {failed ? (
        <p role="alert" className="text-accent-text text-sm">
          Couldn’t withdraw it. Try again.
        </p>
      ) : null}
    </li>
  )
}

function List({
  data,
  failed,
  onRetry,
  onChanged,
}: {
  data: FilmRequest[] | null
  failed: boolean
  onRetry: () => void
  onChanged: () => void
}) {
  if (failed) return <ErrorState title="Your requests didn’t load" onRetry={onRetry} />
  if (!data) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
    )
  }
  if (data.length === 0) {
    return (
      <EmptyState
        title="No requests yet"
        description="Ask for a film that isn’t on Afterglow, and we’ll tell you if it arrives."
      />
    )
  }
  return (
    <ul className="flex flex-col gap-3" aria-label="Your requests">
      {data.map((r) => (
        <Row key={r.id} r={r} onChanged={onChanged} />
      ))}
    </ul>
  )
}

/** Loads the list once signed in; `reload` after a change. */
function useMine() {
  const [data, setData] = useState<FilmRequest[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    requestsApi.mine().then(
      (r) => {
        if (!live) return
        setData(r.items)
        setFailed(false)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [tick])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data, failed, reload }
}

function Signed({ text, titleId }: { text: string; titleId: string }) {
  const mine = useMine()
  return (
    <>
      <section className="bg-surface rounded-2xl p-5" aria-labelledby="ask-heading">
        <h2 id="ask-heading" className="font-display mb-3 text-lg font-bold">
          {titleId ? 'Ask for it where you are' : 'Request a film'}
        </h2>
        {titleId ? (
          <>
            <p className="text-text-2 mb-4">
              The title you opened isn’t licensed for your country yet. Ask for it, and we’ll tell
              you when you can watch it.
            </p>
            <RequestTitle titleId={titleId} onMade={mine.reload} />
          </>
        ) : (
          <RequestForm key={text} initialText={text} onMade={mine.reload} />
        )}
      </section>
      <List data={mine.data} failed={mine.failed} onRetry={mine.reload} onChanged={mine.reload} />
    </>
  )
}

/** The films this account asked for, and what became of each (D-092). */
export function MyRequests({ text = '', titleId = '' }: { text?: string; titleId?: string }) {
  const next = titleId
    ? `/requests?title=${encodeURIComponent(titleId)}`
    : text
      ? `/requests?q=${encodeURIComponent(text)}`
      : '/requests'
  return (
    <div className="page-gutter mx-auto flex max-w-2xl flex-col gap-6 pt-(--nav-height) pb-16">
      <header className="pt-6">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">My requests</h1>
        <p className="text-text-2 mt-2">
          Films you asked for. When one arrives, you’ll get a notification and an email.
        </p>
      </header>
      <SignInGate
        next={next}
        title="Requests are for accounts"
        description="Sign in to ask for films that aren’t on Afterglow yet, and hear when they arrive."
      >
        <Signed text={text} titleId={titleId} />
      </SignInGate>
    </div>
  )
}

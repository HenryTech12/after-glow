'use client'

import Link from 'next/link'
import { useId, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { requestsApi } from '@/lib/api/requests'
import type { FilmRequest } from '@/lib/api/types'

type Outcome =
  | { kind: 'made'; request: FilmRequest; again: boolean }
  | { kind: 'here'; slug: string; title: string }

const field =
  'bg-surface-2 border-border text-text placeholder:text-muted min-h-11 w-full rounded-[var(--radius-md)] border px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]'
const button =
  'bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center justify-center rounded-full px-6 font-semibold disabled:opacity-60'

function here(err: unknown): { slug: string; title: string } | null {
  if (!(err instanceof ApiError) || err.code !== 'REQUEST_ALREADY_AVAILABLE') return null
  const d = err.details as { slug?: unknown; title?: unknown } | undefined
  return typeof d?.slug === 'string' && typeof d.title === 'string'
    ? { slug: d.slug, title: d.title }
    : null
}

function Done({ outcome, onAnother }: { outcome: Outcome; onAnother?: () => void }) {
  if (outcome.kind === 'here') {
    return (
      <div role="status" className="flex flex-col gap-3">
        <p className="text-text">Good news: {outcome.title} is already on Afterglow.</p>
        <Link href={`/title/${outcome.slug}`} className={`${button} self-start`}>
          Open {outcome.title}
        </Link>
      </div>
    )
  }
  return (
    <div role="status" className="flex flex-col gap-3">
      <p className="text-text">
        {outcome.again
          ? `You’ve already asked for ${outcome.request.title_text}. We’ll let you know if it arrives.`
          : `Requested ${outcome.request.title_text}. We’ll let you know if it arrives.`}
      </p>
      {onAnother ? (
        <button
          type="button"
          onClick={onAnother}
          className="text-text-2 hover:text-text min-h-11 self-start font-semibold"
        >
          Ask for another film
        </button>
      ) : null}
    </div>
  )
}

/** Sends one request at a time; `onMade` lets the page refresh its list. */
function useRequest(onMade?: () => void) {
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const send = (body: Parameters<typeof requestsApi.create>[0]) => {
    setPending(true)
    setError(null)
    requestsApi.create(body).then(
      (request) => {
        setPending(false)
        setOutcome({ kind: 'made', request, again: request.already_requested === true })
        onMade?.()
      },
      (err: unknown) => {
        setPending(false)
        const found = here(err)
        if (found) setOutcome({ kind: 'here', ...found })
        else setError(err)
      },
    )
  }
  const reset = () => {
    setOutcome(null)
    setError(null)
  }
  return { send, pending, outcome, reset, error }
}

/** "Request this film" by name: the film, an optional year and a short note (D-092). */
export function RequestForm({
  initialText = '',
  onMade,
}: {
  initialText?: string
  onMade?: () => void
}) {
  const id = useId()
  const [text, setText] = useState(initialText.slice(0, 120))
  const [year, setYear] = useState('')
  const [note, setNote] = useState('')
  const { send, pending, outcome, reset, error } = useRequest(onMade)
  if (outcome) {
    return (
      <Done
        outcome={outcome}
        onAnother={() => {
          reset()
          setText('')
          setYear('')
          setNote('')
        }}
      />
    )
  }
  const fields = error instanceof ApiError ? error.fieldErrors() : {}
  return (
    <form
      className="flex flex-col gap-3 text-left"
      aria-label="Request a film"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim().length < 2) return
        const y = Number(year)
        send({
          title_text: text.trim(),
          year: year && Number.isInteger(y) ? y : null,
          note: note.trim(),
        })
      }}
    >
      <label htmlFor={`${id}-t`} className="text-text-2 text-sm font-semibold">
        Film name
      </label>
      <input
        id={`${id}-t`}
        className={field}
        value={text}
        maxLength={120}
        minLength={2}
        required
        onChange={(e) => setText(e.target.value)}
        placeholder="The film’s name, as you remember it"
      />
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-y`} className="text-text-2 text-sm font-semibold">
            Year <span className="text-muted font-normal">(if you know)</span>
          </label>
          <input
            id={`${id}-y`}
            className={field}
            inputMode="numeric"
            pattern="[0-9]{4}"
            maxLength={4}
            value={year}
            onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-n`} className="text-text-2 text-sm font-semibold">
            Anything that helps <span className="text-muted font-normal">(optional)</span>
          </label>
          <input
            id={`${id}-n`}
            className={field}
            maxLength={280}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Who’s in it, where you saw it"
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-accent-text text-sm">
          {Object.values(fields)[0] ?? (error instanceof Error ? error.message : 'Try again.')}
        </p>
      ) : null}
      <button type="submit" className={`${button} self-start`} disabled={pending}>
        {pending ? 'Requesting…' : 'Request this film'}
      </button>
      <p className="text-muted text-xs">
        Producers and rights owners see how many people asked, never who.
      </p>
    </form>
  )
}

/** "Request it here": a catalogue title the viewer's region doesn't have yet (D-092). */
export function RequestTitle({ titleId, onMade }: { titleId: string; onMade?: () => void }) {
  const { send, pending, outcome, error } = useRequest(onMade)
  if (outcome) return <Done outcome={outcome} />
  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        className={button}
        disabled={pending}
        onClick={() => send({ title_id: titleId })}
      >
        {pending ? 'Requesting…' : 'Request it here'}
      </button>
      {error ? (
        <p role="alert" className="text-accent-text text-sm">
          {error instanceof Error ? error.message : 'Try again.'}
        </p>
      ) : null}
    </div>
  )
}

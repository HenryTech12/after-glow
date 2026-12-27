'use client'

import { useEffect, useId, useRef, useState } from 'react'

import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { PartyMessage, Person } from '@/lib/api/types'
import { send } from '@/lib/realtime'

const TYPING_SHOWN_MS = 3000

function timeOf(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** Renders a message with @mentions highlighted. */
function MessageText({ text, me }: { text: string; me: string }) {
  const parts = text.split(/(@[\p{L}\p{N}_-]+)/u)
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('@') ? (
          <span
            key={i}
            className={`font-semibold ${part.slice(1).toLowerCase() === me.toLowerCase() ? 'text-gold-text' : 'text-accent-text'}`}
          >
            {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

export interface ChatProps {
  partyId: string
  channel: string
  messages: PartyMessage[]
  typing: { by: string; name: string; at: number }[]
  me: Person
  people: Person[]
  disabled: string | null
  onSent: (m: PartyMessage) => void
  /** The host may take down anyone's message. */
  isHost: boolean
  /** A message was deleted, reported away or its author blocked: drop it from the list. */
  onRemoved: (filter: (m: PartyMessage) => boolean) => void
}

const REPORT_REASONS = [
  ['abuse', 'Abuse or harassment'],
  ['spam', 'Spam'],
  ['spoiler', 'Spoiler'],
  ['other', 'Something else'],
] as const

/** Report, block and delete for one message: the same tools as the circles (D-080). */
function MessageActions({
  partyId,
  message,
  mine,
  isHost,
  onRemoved,
  onError,
}: {
  partyId: string
  message: PartyMessage
  mine: boolean
  isHost: boolean
  onRemoved: ChatProps['onRemoved']
  onError: (text: string) => void
}) {
  const [open, setOpen] = useState<'menu' | 'report' | null>(null)
  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    try {
      await fn()
      after()
      setOpen(null)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    }
  }
  const name = message.author?.name ?? 'this person'
  return (
    <div className="relative shrink-0 self-start">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open !== null}
        aria-label={`More options: ${name}`}
        onClick={() => setOpen((o) => (o ? null : 'menu'))}
        className="text-text-2 hover:text-text min-h-9 rounded-full px-2 text-xs opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
      >
        •••
      </button>
      {open === 'menu' && (
        <div
          role="menu"
          className="bg-surface-2 border-border absolute top-9 right-0 z-10 flex w-44 flex-col rounded-xl border p-1 text-sm shadow-lg"
        >
          {!mine && (
            <button
              role="menuitem"
              type="button"
              onClick={() => setOpen('report')}
              className="min-h-10 rounded-lg px-3 text-left hover:bg-white/10"
            >
              Report
            </button>
          )}
          {!mine && message.author && (
            <button
              role="menuitem"
              type="button"
              onClick={() =>
                void run(
                  () => socialApi.blockAuthor(partyId, message.id),
                  () => onRemoved((m) => m.author?.id !== message.author?.id),
                )
              }
              className="min-h-10 rounded-lg px-3 text-left hover:bg-white/10"
            >
              Block {name}
            </button>
          )}
          {(mine || isHost) && (
            <button
              role="menuitem"
              type="button"
              onClick={() =>
                void run(
                  () => socialApi.deleteMessage(partyId, message.id),
                  () => onRemoved((m) => m.id !== message.id),
                )
              }
              className="text-accent-text min-h-10 rounded-lg px-3 text-left hover:bg-white/10"
            >
              {mine ? 'Delete' : 'Remove message'}
            </button>
          )}
        </div>
      )}
      {open === 'report' && (
        <div
          role="menu"
          aria-label="Why are you reporting this?"
          className="bg-surface-2 border-border absolute top-9 right-0 z-10 flex w-52 flex-col rounded-xl border p-1 text-sm shadow-lg"
        >
          {REPORT_REASONS.map(([reason, label]) => (
            <button
              key={reason}
              role="menuitem"
              type="button"
              onClick={() =>
                void run(
                  () => socialApi.reportMessage(partyId, message.id, reason),
                  () => onError('Thanks. The report was sent.'),
                )
              }
              className="min-h-10 rounded-lg px-3 text-left hover:bg-white/10"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Party chat: replies, @mentions, a typing indicator; the server enforces slow mode and mutes. */
export function PartyChat({
  partyId,
  channel,
  messages,
  typing,
  me,
  people,
  disabled,
  onSent,
  isHost,
  onRemoved,
}: ChatProps) {
  const inputId = useId()
  const listRef = useRef<HTMLOListElement>(null)
  const [text, setText] = useState('')
  const [replyTo, setReplyTo] = useState<PartyMessage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lastTyping = useRef(0)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  // Stay at the newest message unless the viewer scrolled up to read.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120
    if (nearBottom) list.scrollTop = list.scrollHeight
  }, [messages.length])

  const typingNow = typing.filter((t) => now - t.at < TYPING_SHOWN_MS && t.by !== me.id)
  const mention = /@([\p{L}\p{N}_-]*)$/u.exec(text)?.[1]
  const suggestions =
    mention !== undefined
      ? people
          .filter((p) => p.id !== me.id && p.name.toLowerCase().startsWith(mention.toLowerCase()))
          .slice(0, 4)
      : []

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    setError(null)
    try {
      const m = await socialApi.sendMessage(partyId, body, replyTo?.id ?? null)
      onSent(m)
      setText('')
      setReplyTo(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Message not sent. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label="Party chat"
      className="flex min-h-0 flex-1 flex-col max-lg:landscape:min-h-80"
    >
      <ol
        ref={listRef}
        aria-live="polite"
        aria-relevant="additions"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3"
      >
        {messages.map((m) =>
          m.kind === 'system' ? (
            <li key={m.id} className="text-muted text-center text-xs">
              {m.text}
            </li>
          ) : (
            <li key={m.id} className="group flex gap-2.5">
              {m.author && <PersonAvatar person={m.author} size="xs" />}
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  <span className="font-semibold">
                    {m.author?.id === me.id ? 'You' : m.author?.name}
                  </span>{' '}
                  <span className="text-muted text-xs">{timeOf(m.created_at)}</span>
                </p>
                {m.reply_to && (
                  <p className="border-border text-text-2 my-0.5 truncate border-l-2 pl-2 text-xs">
                    {m.reply_to.author}: {m.reply_to.text}
                  </p>
                )}
                <p className="text-sm break-words">
                  <MessageText text={m.text} me={me.name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReplyTo(m)}
                aria-label={`Reply to ${m.author?.name ?? 'message'}`}
                className="text-text-2 hover:text-text min-h-9 shrink-0 self-start rounded-full px-2 text-xs opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
              >
                Reply
              </button>
              <MessageActions
                partyId={partyId}
                message={m}
                mine={m.mine ?? m.author?.id === me.id}
                isHost={isHost}
                onRemoved={onRemoved}
                onError={setError}
              />
            </li>
          ),
        )}
      </ol>
      <p className="text-text-2 min-h-5 px-4 text-xs" aria-live="polite">
        {typingNow.length === 1
          ? `${typingNow[0]?.name} is typing…`
          : typingNow.length > 1
            ? 'Several people are typing…'
            : ''}
      </p>
      <form onSubmit={submit} className="border-border flex flex-col gap-2 border-t p-3">
        {replyTo && (
          <div className="bg-surface-2 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">
              Replying to {replyTo.author?.name}: {replyTo.text}
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="min-h-9 px-2 font-semibold"
            >
              Cancel
            </button>
          </div>
        )}
        {suggestions.length > 0 && (
          <ul aria-label="Mention someone" className="flex flex-wrap gap-1">
            {suggestions.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setText((t) => t.replace(/@[\p{L}\p{N}_-]*$/u, `@${p.name} `))}
                  className="bg-surface-2 min-h-9 rounded-full px-3 text-xs font-semibold"
                >
                  @{p.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="text-accent-text text-xs">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <label htmlFor={inputId} className="sr-only">
            Message
          </label>
          <input
            id={inputId}
            value={text}
            disabled={disabled !== null}
            placeholder={disabled ?? 'Say something…'}
            maxLength={500}
            autoComplete="off"
            onChange={(e) => {
              setText(e.target.value)
              const t = Date.now()
              if (t - lastTyping.current > 2000) {
                lastTyping.current = t
                send({ type: 'typing', channel, by: me.id, name: me.name })
              }
            }}
            className="bg-surface-2 border-border min-h-11 min-w-0 flex-1 rounded-full border px-4 text-sm disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={busy || !text.trim() || disabled !== null}
            className="bg-accent hover:bg-accent-hover min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold disabled:opacity-50"
          >
            Send
          </button>
        </div>
      </form>
    </section>
  )
}

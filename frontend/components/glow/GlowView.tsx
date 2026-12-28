'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'

import { LazyOrb } from '@/components/3d/LazyOrb'
import type { OrbState } from '@/components/3d/Orb'
import { ArtImage } from '@/components/art/ArtImage'
import { ApiError, apiRequest } from '@/lib/api/client'
import type { GlowReply, GlowRequest } from '@/lib/api/types'
import { artSeed, formatRuntime } from '@/lib/catalogue'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useSession } from '@/lib/session'

const MOODS = [
  { slug: 'thrilled', label: 'Thrilled' },
  { slug: 'moved', label: 'Moved to tears' },
  { slug: 'laughing', label: 'Laughing' },
  { slug: 'scared', label: 'Scared' },
  { slug: 'mind-bent', label: 'Mind-bent' },
  { slug: 'cosy', label: 'Cosy' },
] as const

const HINTS = [
  'abeg find me something funny',
  'What can four of us watch tonight?',
  'The film where okada riders race across Lagos',
  'A cosy Korean drama under two hours',
]

const LANGS = [
  ['', 'Any language'],
  ['en', 'English'],
  ['yo', 'Yorùbá'],
  ['ha', 'Hausa'],
  ['ig', 'Igbo'],
  ['pcm', 'Nigerian Pidgin'],
  ['ko', 'Korean'],
  ['ja', 'Japanese'],
  ['hi', 'Hindi'],
  ['fr', 'French'],
] as const

interface Recognition {
  lang: string
  interimResults: boolean
  start: () => void
  stop: () => void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error: string }) => void) | null
}
type RecognitionCtor = new () => Recognition

function speechRecognition(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor
    webkitSpeechRecognition?: RecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function greeting(name: string | null): string {
  const h = new Date().getHours()
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
  return name ? `${part}, ${name}` : part
}

const action =
  'border-border inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium hover:bg-white/10'

const askGlow = (body: GlowRequest) => apiRequest<GlowReply>('/glow', { method: 'POST', body })

/** Glow (spec 8.11): moods, plain-language requests, remembered films and group picks. */
export function GlowView() {
  const params = useSearchParams()
  const { info } = useSession()
  const policy = useMotionPolicy()
  const inputId = useId()
  const [text, setText] = useState(params.get('q') ?? '')
  const [maxMinutes, setMaxMinutes] = useState<number | null>(null)
  const [language, setLanguage] = useState('')
  const [groupSize, setGroupSize] = useState<number | null>(null)
  const [reply, setReply] = useState<GlowReply | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [micNote, setMicNote] = useState<string | null>(null)
  const [hint, setHint] = useState(0)
  const [hello, setHello] = useState<string | null>(null)
  const [canListen, setCanListen] = useState(false)
  const recognition = useRef<Recognition | null>(null)

  useEffect(() => {
    const name = info.profile?.name ?? null
    const id = setTimeout(() => {
      setHello(greeting(name))
      setCanListen(speechRecognition() !== null)
    }, 0)
    return () => clearTimeout(id)
  }, [info.profile?.name])

  useEffect(() => {
    if (policy.reduced) return
    const id = setInterval(() => setHint((n) => (n + 1) % HINTS.length), 4000)
    return () => clearInterval(id)
  }, [policy.reduced])

  const ask = async (body: GlowRequest) => {
    setBusy(true)
    setError(null)
    try {
      setReply(
        await askGlow({
          ...body,
          constraints: {
            max_minutes: maxMinutes,
            language: language || null,
            group_size: groupSize,
          },
        }),
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Glow did not answer. Try again.')
    } finally {
      setBusy(false)
    }
  }

  // A mood from Home's "How do you want to feel tonight?" arrives as ?mood=.
  const initialMood = params.get('mood')
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current || (!initialMood && !params.get('q'))) return
    asked.current = true
    const id = setTimeout(() => {
      void ask(initialMood ? { mood: initialMood } : { text: params.get('q') ?? '' })
    }, 0)
    return () => clearTimeout(id)
    // Runs once for the URL the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const listen = () => {
    const Ctor = speechRecognition()
    if (!Ctor) return
    if (listening) {
      recognition.current?.stop()
      return
    }
    const r = new Ctor()
    r.lang = navigator.language || 'en-NG'
    r.interimResults = true
    r.onresult = (e) =>
      setText(
        Array.from(e.results, (x) => x[0]?.transcript ?? '')
          .join(' ')
          .trim(),
      )
    r.onend = () => setListening(false)
    r.onerror = (e) => {
      setListening(false)
      setMicNote(
        e.error === 'not-allowed'
          ? 'Microphone access is off. You can type instead.'
          : 'Didn’t catch that. Try again or type.',
      )
    }
    recognition.current = r
    setMicNote(null)
    setListening(true)
    r.start()
  }

  const orbState: OrbState = listening ? 'listening' : busy ? 'speaking' : 'idle'
  const chip = (active: boolean) =>
    `min-h-11 rounded-full border px-4 text-sm font-medium ${active ? 'border-gold bg-gold/15 text-gold-text' : 'border-border hover:border-gold hover:text-gold-text'}`

  return (
    <div className="page-gutter mx-auto flex max-w-4xl flex-col items-center gap-6 pt-(--nav-height) pb-16 text-center">
      <div className="pt-6">
        <LazyOrb size={140} state={orbState} waveforms />
      </div>
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-3xl font-extrabold md:text-4xl">{hello ?? 'Glow'}</h1>
        <p className="text-text-2">
          How do you want to feel tonight? Tell me, or describe a film you remember.
        </p>
      </div>

      <p className="text-gold-text text-xs font-semibold tracking-wide uppercase">Movie SOS</p>
      <ul className="flex flex-wrap justify-center gap-2">
        {MOODS.map((m) => {
          const on = !!reply?.intent.moods.includes(m.slug)
          return (
            <li key={m.slug}>
              <button
                aria-pressed={on}
                onClick={() => void ask({ mood: m.slug, text })}
                className={chip(on)}
              >
                {m.label}
              </button>
            </li>
          )
        })}
      </ul>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim()) void ask({ text })
        }}
        className="flex w-full max-w-2xl flex-col gap-3"
      >
        <label htmlFor={inputId} className="sr-only">
          Ask Glow
        </label>
        <div className="bg-surface border-border flex items-center gap-2 rounded-full border p-1.5 pl-5">
          <input
            id={inputId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
            placeholder={HINTS[hint]}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-left outline-none"
          />
          {canListen && (
            <button
              type="button"
              onClick={listen}
              aria-pressed={listening}
              aria-label={listening ? 'Stop listening' : 'Speak to Glow'}
              className={`grid size-11 shrink-0 place-items-center rounded-full ${listening ? 'bg-accent' : 'hover:bg-white/10'}`}
            >
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                aria-hidden="true"
              >
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="bg-accent hover:bg-accent-hover min-h-11 shrink-0 rounded-full px-5 font-semibold disabled:opacity-50"
          >
            Ask
          </button>
        </div>
        <p role="status" className="text-text-2 min-h-5 text-sm">
          {listening ? 'Listening…' : busy ? 'Finding your picks…' : (micNote ?? '')}
        </p>
        <fieldset className="flex flex-wrap items-center justify-center gap-2">
          <legend className="sr-only">Constraints</legend>
          <button
            type="button"
            aria-pressed={maxMinutes === 100}
            onClick={() => setMaxMinutes((m) => (m === 100 ? null : 100))}
            className={chip(maxMinutes === 100)}
          >
            Under 100 min
          </button>
          <button
            type="button"
            aria-pressed={groupSize !== null}
            onClick={() => setGroupSize((g) => (g ? null : 4))}
            className={chip(groupSize !== null)}
          >
            With friends
          </button>
          {groupSize !== null && (
            <label className="flex items-center gap-2 text-sm">
              How many?
              <input
                type="number"
                min={2}
                max={20}
                value={groupSize}
                onChange={(e) =>
                  setGroupSize(Math.min(20, Math.max(2, Number(e.target.value) || 2)))
                }
                className="bg-surface-2 border-border min-h-11 w-20 rounded-xl border px-3"
              />
            </label>
          )}
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">Language</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="bg-surface-2 border-border min-h-11 rounded-full border px-3"
            >
              {LANGS.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      </form>

      {error && (
        <p role="alert" className="text-accent-text">
          {error}
        </p>
      )}

      {reply && (
        <section aria-label="Glow’s picks" className="flex w-full flex-col gap-4 text-left">
          <p className="font-display text-xl font-semibold">{reply.reply}</p>
          {reply.picks.length > 0 && (
            <ol className="grid gap-4 md:grid-cols-3">
              {reply.picks.map((p, i) => {
                const start = `/parties?start=${encodeURIComponent(p.title.slug)}`
                return (
                  <li
                    key={p.title.id}
                    className="bg-surface flex flex-col gap-3 overflow-hidden rounded-3xl"
                  >
                    <Link
                      href={`/title/${p.title.slug}`}
                      aria-label={p.title.title}
                      className="block"
                    >
                      <ArtImage
                        seed={artSeed(p.title)}
                        aspect="backdrop"
                        sizes="(min-width: 768px) 30vw, 90vw"
                        decorative
                        className="h-auto w-full"
                      />
                    </Link>
                    <div className="flex flex-1 flex-col gap-2 px-4 pb-4">
                      <p className="text-gold-text text-xs font-semibold tracking-wide uppercase">
                        Pick {i + 1}
                      </p>
                      <h2 className="font-display text-lg font-bold">{p.title.title}</h2>
                      <p className="text-muted text-sm">
                        {p.title.year} · {formatRuntime(p.title.runtime_min)} · {p.title.age_rating}
                      </p>
                      <p className="text-text-2 text-sm">
                        <span className="text-text font-semibold">Why this pick: </span>
                        {p.why}
                      </p>
                      <div className="mt-auto flex flex-wrap gap-2 pt-2">
                        <Link
                          href={`/watch/${p.title.slug}`}
                          className="bg-accent inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
                        >
                          Play
                        </Link>
                        {reply.can_start_party ? (
                          <Link href={start} className={action}>
                            Start a watch party with this
                          </Link>
                        ) : (
                          // Watch parties are for accounts; a kids profile doesn't host them.
                          !info.user && (
                            <Link
                              href={`/login?next=${encodeURIComponent(start)}`}
                              className={action}
                            >
                              Sign in to watch together
                            </Link>
                          )
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ol>
          )}
        </section>
      )}
    </div>
  )
}

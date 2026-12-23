'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'

import { FormMessage, primaryButton, secondaryButton } from '@/components/auth/forms'
import { Icon } from '@/components/ui/Icon'
import { ApiError, api } from '@/lib/api/client'
import type { DataModeSetting, Facets } from '@/lib/api/types'
import { nextQuery } from '@/lib/auth/redirect'
import { getConnection, networkSuggestsSaver } from '@/lib/network'
import { MODE_DESCRIPTIONS } from '@/lib/player/quality'
import { refreshSession, useSession } from '@/lib/session'
import { DATA_MODES, DATA_MODE_LABELS, usePreferences } from '@/lib/store/preferences'

type Step = 'genres' | 'countries' | 'languages' | 'data'
const STEPS: readonly Step[] = ['genres', 'countries', 'languages', 'data']
const MAX_PICKS = 30

const COPY: Record<Step, { title: string; description: string }> = {
  genres: {
    title: 'What do you love watching?',
    description: 'Pick a few genres. We’ll use them for your first recommendations.',
  },
  countries: {
    title: 'Where should your films come from?',
    description: 'Choose countries and regions you want to see more of. Skip to keep it global.',
  },
  languages: {
    title: 'Which languages do you watch in?',
    description: 'Audio or subtitles. We’ll favour titles you can follow.',
  },
  data: {
    title: 'How should we use your data?',
    description: 'You can change this any time, and in the player.',
  },
}

function Chips({
  options,
  picked,
  onToggle,
  label,
}: {
  options: { id: string; name: string }[]
  picked: ReadonlySet<string>
  onToggle: (id: string) => void
  label: string
}) {
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = picked.has(o.id)
        return (
          <li key={o.id}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(o.id)}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors duration-(--dur-fast) ${
                on
                  ? 'bg-accent border-accent text-text'
                  : 'border-border-strong text-text-2 hover:text-text hover:bg-white/6'
              }`}
            >
              {on && <Icon name="check" className="size-4" />}
              {o.name}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function OnboardingView({ next }: { next: string }) {
  const router = useRouter()
  const session = useSession()
  const [facets, setFacets] = useState<Facets | null>(null)
  const [facetsError, setFacetsError] = useState(false)
  const [step, setStep] = useState<Step>('genres')
  const [picks, setPicks] = useState<Record<'genres' | 'countries' | 'languages', Set<string>>>({
    genres: new Set(),
    countries: new Set(),
    languages: new Set(),
  })
  const [mode, setMode] = useState<DataModeSetting | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const profile = session.info.profile

  const suggested: DataModeSetting = useMemo(
    () =>
      typeof navigator !== 'undefined' && networkSuggestsSaver(getConnection()) ? 'saver' : 'auto',
    [],
  )

  useEffect(() => {
    if (session.status !== 'ready') return
    if (!session.info.user) router.replace(`/login${nextQuery(`/onboarding${nextQuery(next)}`)}`)
    else if (!session.info.profile) router.replace(`/profiles${nextQuery(next)}`)
  }, [session.status, session.info.user, session.info.profile, router, next])

  useEffect(() => {
    let live = true
    api
      .facets()
      .then((f) => live && setFacets(f))
      .catch(() => live && setFacetsError(true))
    return () => {
      live = false
    }
  }, [facetsError])

  useEffect(() => {
    heading.current?.focus()
  }, [step])

  const index = STEPS.indexOf(step)
  const options = useMemo(() => {
    if (!facets) return []
    if (step === 'genres') return facets.genres.map((g) => ({ id: g.slug, name: g.name }))
    if (step === 'countries') return facets.countries.map((c) => ({ id: c.code, name: c.name }))
    if (step === 'languages') return facets.languages.map((l) => ({ id: l.code, name: l.name }))
    return []
  }, [facets, step])

  const toggle = (id: string) => {
    if (step === 'data') return
    setPicks((p) => {
      const set = new Set(p[step])
      if (set.has(id)) set.delete(id)
      else if (set.size < MAX_PICKS) set.add(id)
      return { ...p, [step]: set }
    })
  }

  const finish = async () => {
    if (!profile) return
    const dataMode = mode ?? suggested
    setSaving(true)
    setMessage(null)
    try {
      await api.updateProfile(profile.id, {
        preferences: {
          genres: [...picks.genres],
          countries: [...picks.countries],
          languages: [...picks.languages],
        },
        data_mode: dataMode,
        onboarded: true,
      })
      usePreferences.getState().setDataMode(dataMode)
      await refreshSession().catch(() => undefined)
      router.replace(next)
    } catch (err) {
      setSaving(false)
      setMessage(err instanceof ApiError ? err.message : 'We could not save that. Try again.')
    }
  }

  const advance = () => {
    const following = STEPS[index + 1]
    if (following) setStep(following)
    else void finish()
  }

  if (session.status !== 'ready' || !profile) {
    return (
      <p role="status" className="text-text-2 py-16">
        Loading…
      </p>
    )
  }

  const copy = COPY[step]
  const chosen = mode ?? suggested
  return (
    <div className="flex w-full max-w-2xl flex-col">
      <p className="text-text-2 text-sm font-medium">
        Step {index + 1} of {STEPS.length} · {profile.name}
      </p>
      <div
        className="bg-surface-2 mt-3 h-1 overflow-hidden rounded-full"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={STEPS.length}
        aria-valuenow={index + 1}
      >
        <div
          className="bg-accent h-full transition-[width] duration-(--dur-base)"
          style={{ width: `${((index + 1) / STEPS.length) * 100}%` }}
        />
      </div>
      <h1
        ref={heading}
        tabIndex={-1}
        className="font-display mt-8 text-3xl font-semibold text-balance outline-none sm:text-4xl"
      >
        {copy.title}
      </h1>
      <p className="text-text-2 mt-2">{copy.description}</p>

      <div className="mt-8 min-h-48">
        {message && (
          <div className="mb-4">
            <FormMessage>{message}</FormMessage>
          </div>
        )}
        {step === 'data' ? (
          <fieldset>
            <legend className="sr-only">Data mode</legend>
            <ul className="flex flex-col gap-2">
              {DATA_MODES.map((m) => (
                <li key={m}>
                  <label
                    className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border p-4 ${
                      chosen === m ? 'border-accent bg-accent/10' : 'border-border hover:bg-white/4'
                    }`}
                  >
                    <input
                      type="radio"
                      name="data-mode"
                      value={m}
                      checked={chosen === m}
                      onChange={() => setMode(m)}
                      className="accent-accent mt-1 size-4"
                    />
                    <span>
                      <span className="font-semibold">{DATA_MODE_LABELS[m]}</span>
                      {m === suggested && (
                        <span className="border-gold/60 text-gold-text ml-2 rounded-full border px-2 text-xs font-semibold">
                          Suggested for your connection
                        </span>
                      )}
                      <span className="text-text-2 block text-sm">{MODE_DESCRIPTIONS[m]}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ) : facetsError ? (
          <div className="flex flex-col items-start gap-3">
            <FormMessage>We could not load the choices.</FormMessage>
            <button
              type="button"
              onClick={() => setFacetsError(false)}
              className="bg-accent min-h-11 rounded-full px-6 font-semibold"
            >
              Retry
            </button>
          </div>
        ) : !facets ? (
          <div className="flex flex-wrap gap-2" aria-busy="true">
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i} className="bg-surface-2 h-11 w-24 animate-pulse rounded-full" />
            ))}
          </div>
        ) : (
          <Chips options={options} picked={picks[step]} onToggle={toggle} label={copy.title} />
        )}
      </div>

      <div className="mt-10 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
        <div className="flex gap-3">
          {index > 0 && (
            <button
              type="button"
              onClick={() => setStep(STEPS[index - 1] ?? 'genres')}
              className={`${secondaryButton} sm:w-auto`}
            >
              Back
            </button>
          )}
          {step !== 'data' && (
            <button
              type="button"
              onClick={advance}
              className="text-text-2 hover:text-text min-h-12 px-4 font-medium"
            >
              Skip
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={advance}
          disabled={saving}
          aria-busy={saving || undefined}
          className={`${primaryButton} sm:w-auto sm:min-w-40`}
        >
          {step === 'data' ? (saving ? 'Saving…' : 'Start watching') : 'Continue'}
        </button>
      </div>
    </div>
  )
}

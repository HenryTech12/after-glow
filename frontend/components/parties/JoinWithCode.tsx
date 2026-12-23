'use client'

import { useRouter } from 'next/navigation'
import { useId, useRef, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import { checkPartyCode } from '@/lib/party/code'

const SHAPE_MESSAGES = {
  empty: 'Enter the party code.',
  length: 'Codes look like GLOW-XXXX-XXXX.',
  characters: 'Codes use letters and numbers without 0, O, 1, I or L.',
} as const

/** "Join with code": instant shape checks here; the server decides if the code is real. */
export function JoinWithCode({ initialCode = '' }: { initialCode?: string }) {
  const router = useRouter()
  const inputId = useId()
  const errorId = useId()
  const [value, setValue] = useState(initialCode)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // One key per attempt at a code, so a retried request cannot join twice.
  const attempt = useRef<{ code: string; key: string } | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setPending(null)
    const check = checkPartyCode(value)
    if (!check.ok) {
      setError(SHAPE_MESSAGES[check.reason])
      return
    }
    setValue(check.code)
    setError(null)
    setBusy(true)
    if (attempt.current?.code !== check.code) {
      attempt.current = { code: check.code, key: crypto.randomUUID() }
    }
    try {
      const res = await socialApi.joinWithCode(check.code, attempt.current.key)
      if (res.status === 'joined') {
        router.push(`/parties/${res.party.id}`)
        return
      }
      setPending(`Request sent. ${res.party.host.name} will let you in.`)
    } catch (err) {
      attempt.current = null
      setError(err instanceof ApiError ? err.message : 'Could not reach the party. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-2" aria-label="Join with code">
      <label htmlFor={inputId} className="text-sm font-semibold">
        Join with code
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          placeholder="GLOW-XXXX-XXXX"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={20}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || pending ? errorId : undefined}
          className={`bg-surface-2 text-text min-h-12 w-full min-w-0 rounded-full border px-4 font-semibold tracking-[0.12em] uppercase placeholder:font-normal placeholder:tracking-normal placeholder:normal-case ${error ? 'border-accent' : 'border-border'}`}
        />
        <button
          type="submit"
          disabled={busy}
          className="bg-surface-2 border-border-strong min-h-12 shrink-0 rounded-full border px-5 font-semibold hover:bg-white/12 disabled:opacity-60"
        >
          {busy ? 'Joining…' : 'Join'}
        </button>
      </div>
      <p
        id={errorId}
        role={error ? 'alert' : 'status'}
        className={`min-h-5 text-sm ${error ? 'text-accent-text' : 'text-text-2'}`}
      >
        {error ?? pending}
      </p>
    </form>
  )
}

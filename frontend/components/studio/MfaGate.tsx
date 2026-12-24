'use client'

import { type FormEvent, useEffect, useState } from 'react'

import { studioApi } from '@/lib/api/studio'

import { Field, Notice, errorText, input, primary } from './kit'

/**
 * Staff roles need two-step sign-in (spec 13): the API refuses staff requests without a TOTP
 * check on this session in the last MFA_MAX_AGE_HOURS. This asks for one, setting it up first
 * when the account has none.
 */
export function MfaGate({ enabled, onDone }: { enabled: boolean; onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (enabled) return
    let live = true
    studioApi
      .mfaSetup()
      .then((s) => live && setSetup(s))
      .catch((err: unknown) => live && setError(errorText(err)))
    return () => {
      live = false
    }
  }, [enabled])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await (enabled ? studioApi.mfaVerify(code) : studioApi.mfaEnable(code))
      onDone()
    } catch (err) {
      setError(errorText(err))
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-surface mx-auto mt-10 flex max-w-xl flex-col gap-4 rounded-3xl p-6">
      <h1 className="font-display text-2xl font-extrabold">
        {enabled ? 'Confirm it’s you' : 'Turn on two-step sign-in'}
      </h1>
      {enabled ? (
        <p className="text-text-2">Enter the 6-digit code from your authenticator app.</p>
      ) : (
        <>
          <p className="text-text-2">
            Staff accounts need an authenticator app (for example Google Authenticator, Microsoft
            Authenticator or 1Password). Add this account to it, then enter the code it shows.
          </p>
          {setup && (
            <div className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-4 text-sm">
              <span className="text-text-2">Setup key (enter it in the app):</span>
              <code className="text-gold-text font-mono text-base tracking-wider break-all">
                {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
              </code>
              <a href={setup.otpauth_uri} className="text-text-2 underline">
                Open in an authenticator app on this device
              </a>
            </div>
          )}
        </>
      )}
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <Field label="Code">
          <input
            className={input}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" className={primary} disabled={busy || code.length !== 6}>
          {busy ? 'Checking…' : enabled ? 'Confirm' : 'Turn on'}
        </button>
      </form>
    </div>
  )
}

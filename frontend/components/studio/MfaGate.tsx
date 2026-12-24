'use client'

import { type FormEvent, useEffect, useState } from 'react'

import { studioApi } from '@/lib/api/studio'

import { Field, Notice, errorText, input, primary } from './kit'

const BACKUP_RE = /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/

/** Shown once: the API keeps only their HMACs (D-066). */
export function BackupCodesList({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false)
  const copy = () => void navigator.clipboard?.writeText(codes.join('\n')).catch(() => undefined)
  const download = () => {
    const url = URL.createObjectURL(new Blob([codes.join('\n') + '\n'], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'afterglow-backup-codes.txt'
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <section aria-labelledby="backup-codes" className="flex flex-col gap-3">
      <h2 id="backup-codes" className="font-display text-xl font-extrabold">
        Save your backup codes
      </h2>
      <p className="text-text-2">
        If you lose your phone, each code signs you in once instead of the app. Keep them somewhere
        safe: you won’t see them again.
      </p>
      <ol
        aria-label="Backup codes"
        className="bg-surface-2 grid grid-cols-2 gap-2 rounded-2xl p-4 font-mono text-base tracking-wider"
      >
        {codes.map((c) => (
          <li key={c} className="text-gold-text">
            {c}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="min-h-11 rounded-xl px-3 underline">
          Copy
        </button>
        <button type="button" onClick={download} className="min-h-11 rounded-xl px-3 underline">
          Download
        </button>
      </div>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="accent-accent size-5"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        I’ve saved these codes
      </label>
      <button type="button" className={primary} disabled={!saved} onClick={onDone}>
        Continue to Studio
      </button>
    </section>
  )
}

/**
 * Staff roles need two-step sign-in (spec 13): the API refuses staff requests without a check
 * on this session in the last MFA_MAX_AGE_HOURS. This asks for one (an authenticator code or a
 * backup code), setting two-step sign-in up first when the account has none.
 */
export function MfaGate({ enabled, onDone }: { enabled: boolean; onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [useBackup, setUseBackup] = useState(false)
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

  const ready = useBackup ? BACKUP_RE.test(code) : code.length === 6

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (enabled) {
        await studioApi.mfaVerify(code)
        onDone()
      } else {
        setCodes((await studioApi.mfaEnable(code)).backup_codes)
      }
    } catch (err) {
      setError(errorText(err))
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  if (codes) {
    return (
      <div className="bg-surface mx-auto mt-10 flex max-w-xl flex-col gap-4 rounded-3xl p-6">
        <BackupCodesList codes={codes} onDone={onDone} />
      </div>
    )
  }

  return (
    <div className="bg-surface mx-auto mt-10 flex max-w-xl flex-col gap-4 rounded-3xl p-6">
      <h1 className="font-display text-2xl font-extrabold">
        {enabled ? 'Confirm it’s you' : 'Turn on two-step sign-in'}
      </h1>
      {enabled ? (
        <p className="text-text-2">
          {useBackup
            ? 'Enter one of your backup codes. Each works once.'
            : 'Enter the 6-digit code from your authenticator app.'}
        </p>
      ) : (
        <>
          <p className="text-text-2">
            Staff accounts need an authenticator app (for example Google Authenticator, Microsoft
            Authenticator or 1Password). Add this account to it, then enter the code it shows.
          </p>
          {setup && (
            <div className="bg-surface-2 flex flex-col gap-2 rounded-2xl p-4 text-sm">
              <span className="text-text-2">Setup key (enter it in the app):</span>
              <code
                data-testid="mfa-secret"
                className="text-gold-text font-mono text-base tracking-wider break-all"
              >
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
        <Field label={useBackup ? 'Backup code' : 'Code'}>
          {useBackup ? (
            <input
              className={input}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={9}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
            />
          ) : (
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
          )}
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" className={primary} disabled={busy || !ready}>
          {busy ? 'Checking…' : enabled ? 'Confirm' : 'Turn on'}
        </button>
        {enabled && (
          <button
            type="button"
            className="text-text-2 min-h-11 self-start underline"
            onClick={() => {
              setUseBackup((b) => !b)
              setCode('')
              setError(null)
            }}
          >
            {useBackup ? 'Use the authenticator app' : 'Use a backup code'}
          </button>
        )}
      </form>
    </div>
  )
}

/** Unused backup codes, and a new set for a fresh authenticator code. */
export function BackupCodesPanel({ left, onChanged }: { left: number; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (codes) {
    return (
      <div className="bg-surface rounded-2xl p-4">
        <BackupCodesList
          codes={codes}
          onDone={() => {
            setCodes(null)
            setOpen(false)
            onChanged()
          }}
        />
      </div>
    )
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setCodes((await studioApi.mfaBackupCodes(code)).backup_codes)
      setCode('')
    } catch (err) {
      setError(errorText(err))
      setCode('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="text-text-2 flex flex-col gap-2 px-3 text-xs">
      <p>
        {left} backup {left === 1 ? 'code' : 'codes'} left
      </p>
      {open ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
          <Field label="Code from your authenticator app">
            <input
              className={input}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          {error && <Notice kind="error">{error}</Notice>}
          <button type="submit" className={primary} disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Get new codes'}
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="min-h-11 self-start underline"
          onClick={() => setOpen(true)}
        >
          New backup codes
        </button>
      )}
    </div>
  )
}

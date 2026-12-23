'use client'

import Link from 'next/link'
import { type InputHTMLAttributes, type ReactNode, forwardRef, useId, useState } from 'react'
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form'

import { ApiError } from '@/lib/api/client'

export const primaryButton =
  'bg-accent text-text hover:bg-accent-hover inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full px-6 font-semibold transition-colors duration-(--dur-fast) disabled:cursor-wait disabled:opacity-70'

export const secondaryButton =
  'border-border-strong text-text inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full border px-6 font-semibold transition-colors duration-(--dur-fast) hover:bg-white/8 disabled:opacity-70'

/** The centred panel every account page uses. */
export function AuthPanel({
  title,
  description,
  children,
  footer,
}: {
  title: string
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="bg-surface/80 border-border mx-auto w-full max-w-md rounded-3xl border p-6 shadow-2xl backdrop-blur sm:p-8">
      <h1 className="font-display text-3xl font-semibold text-balance">{title}</h1>
      {description && <div className="text-text-2 mt-2 text-pretty">{description}</div>}
      <div className="mt-6">{children}</div>
      {footer && <div className="text-text-2 mt-6 text-center text-sm">{footer}</div>}
    </div>
  )
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  error?: string
  hint?: string
}

/** A labelled input with its error tied to it for screen readers. */
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, error, hint, className = '', type = 'text', ...input },
  ref,
) {
  const id = useId()
  const [shown, setShown] = useState(false)
  const isPassword = type === 'password'
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(' ')
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-text-2 text-sm font-medium">
        {label}
      </label>
      <div
        className={`bg-surface-2 focus-within:border-text-2 flex items-center rounded-xl border transition-colors ${
          error ? 'border-accent-text' : 'border-border'
        }`}
      >
        <input
          ref={ref}
          id={id}
          type={isPassword && shown ? 'text' : type}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          className="text-text placeholder:text-muted min-h-12 w-full bg-transparent px-4 outline-none"
          {...input}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-pressed={shown}
            className="text-text-2 hover:text-text min-h-11 shrink-0 px-4 text-sm font-medium"
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {hint && !error && (
        <p id={`${id}-hint`} className="text-muted text-sm">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-accent-text text-sm">
          {error}
        </p>
      )}
    </div>
  )
})

/** A form-level message (server error, offline, success). */
export function FormMessage({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'ok'
  children: ReactNode
}) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-xl border px-4 py-3 text-sm ${
        tone === 'error'
          ? 'border-accent/60 bg-accent/10 text-text'
          : 'border-gold/50 bg-gold/10 text-text'
      }`}
    >
      {children}
    </p>
  )
}

export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button type="submit" disabled={busy} aria-busy={busy || undefined} className={primaryButton}>
      {busy && (
        <span
          aria-hidden="true"
          className="border-text/40 border-t-text size-4 animate-spin rounded-full border-2"
        />
      )}
      {children}
    </button>
  )
}

/** Puts an API error on the form: field messages where the API names a field, else a banner. */
export function applyApiError<T extends FieldValues>(
  err: unknown,
  setError: UseFormSetError<T>,
  fields: readonly Path<T>[],
): string | null {
  if (err instanceof ApiError) {
    const byField = err.fieldErrors()
    let placed = false
    for (const f of fields) {
      const msg = byField[f]
      if (msg) {
        setError(f, { type: 'server', message: msg })
        placed = true
      }
    }
    return placed ? null : err.message
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'You’re offline. Check your connection and try again.'
  }
  return 'Something went wrong. Please try again.'
}

/** "Continue with Google": the live app goes to the API's OAuth start; mock mode previews it. */
export function GoogleButton({ next }: { next: string }) {
  const q = next === '/home' ? '' : `?next=${encodeURIComponent(next)}`
  return (
    <Link href={`/auth/google${q}`} className={secondaryButton}>
      Continue with Google
    </Link>
  )
}

export function OrDivider() {
  return (
    <div className="text-muted my-5 flex items-center gap-3 text-xs tracking-widest uppercase">
      <span className="bg-border h-px flex-1" />
      or
      <span className="bg-border h-px flex-1" />
    </div>
  )
}

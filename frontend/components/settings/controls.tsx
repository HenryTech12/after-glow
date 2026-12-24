'use client'

import { type ReactNode, useId } from 'react'

/** A titled settings section with an anchor for the section menu. */
export function Section({
  id,
  title,
  description,
  children,
}: {
  id: string
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="border-border scroll-mt-(--nav-height) border-t pt-8"
    >
      <h2 id={`${id}-title`} className="font-display text-2xl font-semibold">
        {title}
      </h2>
      {description && <div className="text-text-2 mt-1 text-sm">{description}</div>}
      <div className="mt-5 flex flex-col gap-5">{children}</div>
    </section>
  )
}

/** An on/off switch with a visible label and optional description. */
export function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string
  description?: ReactNode
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {description && (
          <p id={`${id}-desc`} className="text-text-2 mt-0.5 text-sm">
            {description}
          </p>
        )}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? `${id}-desc` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="group grid min-h-11 min-w-14 shrink-0 place-items-center disabled:opacity-50"
      >
        <span
          className={`relative block h-7 w-12 shrink-0 rounded-full transition-colors duration-(--dur-fast) ${
            checked ? 'bg-accent' : 'bg-surface-2 border-border-strong border'
          }`}
        >
          {/* Placed from the track's own left edge (`left-0`). Without it the knob started from
              the button's centred text position and slid past the track (D-059). */}
          <span
            className={`bg-text absolute top-1/2 left-0 size-5 -translate-y-1/2 rounded-full transition-transform duration-(--dur-fast) motion-reduce:transition-none ${
              checked ? 'translate-x-6' : 'translate-x-[3px]'
            }`}
          />
        </span>
      </button>
    </div>
  )
}

/** A radio group shown as cards. */
export function Choice<T extends string>({
  legend,
  value,
  options,
  onChange,
  columns = 1,
}: {
  legend: string
  value: T
  options: readonly { value: T; label: string; description?: string }[]
  onChange: (value: T) => void
  columns?: 1 | 2 | 3
}) {
  const name = useId()
  return (
    <fieldset>
      <legend className="font-medium">{legend}</legend>
      <div
        className={`mt-2 grid gap-2 ${columns === 3 ? 'sm:grid-cols-3' : columns === 2 ? 'sm:grid-cols-2' : ''}`}
      >
        {options.map((o) => (
          <label
            key={o.value}
            className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-2xl border p-3 transition-colors duration-(--dur-fast) ${
              value === o.value ? 'border-accent bg-accent/10' : 'border-border hover:bg-white/4'
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="accent-accent mt-1 size-4 shrink-0"
            />
            <span>
              <span className="font-semibold">{o.label}</span>
              {o.description && <span className="text-text-2 block text-sm">{o.description}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** "Saved" / "Saving…" / error, announced politely. */
export function SaveStatus({
  state,
  onRetry,
}: {
  state: 'idle' | 'saving' | 'saved' | 'error'
  onRetry: () => void
}) {
  return (
    <p role="status" className="min-h-6 text-sm">
      {state === 'saving' && <span className="text-text-2">Saving…</span>}
      {state === 'saved' && <span className="text-text-2">Saved</span>}
      {state === 'error' && (
        <span className="text-accent-text">
          Not saved.{' '}
          <button type="button" onClick={onRetry} className="font-semibold underline">
            Try again
          </button>
        </span>
      )}
    </p>
  )
}

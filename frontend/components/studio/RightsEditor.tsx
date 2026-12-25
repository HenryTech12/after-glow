'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { LicenceType, StudioTitle, TerritoryAgeRating, TitleRights } from '@/lib/api/types'

import { btn, errorText, Field, input, Notice, primary } from './kit'

const FLAGS: { key: keyof TitleRights; label: string }[] = [
  { key: 'downloads', label: 'Downloads (PWA, non-DRM)' },
  { key: 'clips', label: 'Clips' },
  { key: 'live_commentary', label: 'Live commentary' },
  { key: 'guest_playback', label: 'Guest playback (no account)' },
  { key: 'translation', label: 'Auto-translated subtitles' },
]

// The launch catalogue (D-064): public domain, Creative Commons, or the owner's permission.
export const LICENCE_LABELS: Record<LicenceType, string> = {
  public_domain: 'Public domain',
  cc0: 'Creative Commons CC0',
  cc_by: 'Creative Commons BY',
  cc_by_sa: 'Creative Commons BY-SA',
  cc_by_nd: 'Creative Commons BY-ND',
  cc_by_nc: 'Creative Commons BY-NC',
  cc_by_nc_sa: 'Creative Commons BY-NC-SA',
  cc_by_nc_nd: 'Creative Commons BY-NC-ND',
  owner_permission: 'Owner’s recorded permission',
}

/** The date part of an ISO time, for a date input (licence windows are whole UTC days). */
const day = (iso: string) => iso.slice(0, 10)
const startOf = (date: string) => `${date}T00:00:00Z`

/** Rights editor (spec 8.16, D-064): the licence record and its proof, the licence window,
 * territories, age ratings per territory, DRM and the allowed uses. */
export function RightsEditor({
  title,
  countries,
  editable,
  onSaved,
}: {
  title: StudioTitle
  countries: { code: string; name: string }[]
  editable: boolean
  onSaved: (t: StudioTitle) => void
}) {
  const [r, setR] = useState(title.rights)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const toggle = (code: string) =>
    setR((x) => ({
      ...x,
      territories: x.territories.includes(code)
        ? x.territories.filter((c) => c !== code)
        : [...x.territories, code],
    }))
  const setRating = (i: number, change: Partial<TerritoryAgeRating>) =>
    setR((x) => ({
      ...x,
      age_ratings: x.age_ratings.map((a, n) => (n === i ? { ...a, ...change } : a)),
    }))
  const blockers = title.publish_blockers
  return (
    <form
      aria-labelledby="rights-h"
      className="bg-surface flex flex-col gap-4 rounded-3xl p-4"
      onSubmit={async (e) => {
        e.preventDefault()
        setMsg(null)
        try {
          // The editor shows the confirmation: this form remounts with the saved rights.
          onSaved(await studioApi.rights(title.id, r))
        } catch (err) {
          setMsg({ kind: 'error', text: errorText(err) })
        }
      }}
    >
      <h2 id="rights-h" className="font-display text-lg font-semibold">
        Rights
      </h2>
      {!editable && <p className="text-text-2 text-sm">Only editors and admins change rights.</p>}
      {title.status !== 'published' && blockers.length > 0 && (
        <div role="note" className="border-gold/40 rounded-2xl border p-3 text-sm">
          <p className="text-gold-text font-medium">Before this title can publish, add:</p>
          <ul className="text-text-2 mt-1 list-disc pl-5">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      <fieldset disabled={!editable} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">Licence record</legend>
          <Field label="Licence type">
            <select
              value={r.licence_type ?? ''}
              onChange={(e) =>
                setR({ ...r, licence_type: (e.target.value || null) as LicenceType | null })
              }
              className={input}
            >
              <option value="">Not set</option>
              {Object.entries(LICENCE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Source" hint="Where the film and its licence come from.">
            <input
              value={r.licence_source}
              maxLength={500}
              onChange={(e) => setR({ ...r, licence_source: e.target.value })}
              className={input}
            />
          </Field>
          <Field
            label="Proof of licence"
            hint="A link to the licence or the signed permission (https://)."
          >
            <input
              type="url"
              inputMode="url"
              value={r.licence_proof_url}
              maxLength={500}
              onChange={(e) => setR({ ...r, licence_proof_url: e.target.value })}
              className={input}
            />
          </Field>
          <Field label="Rights owner">
            <input
              value={r.owner}
              maxLength={160}
              onChange={(e) => setR({ ...r, owner: e.target.value })}
              className={input}
            />
          </Field>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Licence starts" hint="From the start of this day (UTC).">
            <input
              type="date"
              value={day(r.starts_at)}
              onChange={(e) => e.target.value && setR({ ...r, starts_at: startOf(e.target.value) })}
              className={input}
            />
          </Field>
          <Field label="Licence ends" hint="Hidden everywhere from the start of this day (UTC).">
            <input
              type="date"
              value={day(r.ends_at)}
              onChange={(e) => e.target.value && setR({ ...r, ends_at: startOf(e.target.value) })}
              className={input}
            />
          </Field>
        </div>
        <Field label="Tier" hint="One free tier until plans are decided.">
          <input value="Free" readOnly className={input} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Territories</legend>
          <div className="flex gap-4 text-sm">
            {(['allow', 'deny'] as const).map((m) => (
              <label key={m} className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="tmode"
                  checked={r.territory_mode === m}
                  onChange={() => setR({ ...r, territory_mode: m })}
                  className="accent-accent size-5"
                />
                {m === 'allow' ? 'Only these countries' : 'Everywhere except these'}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {countries.map((c) => (
              <label
                key={c.code}
                className={`flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm ${r.territories.includes(c.code) ? 'border-accent bg-accent/15' : 'border-border'}`}
              >
                <input
                  type="checkbox"
                  checked={r.territories.includes(c.code)}
                  onChange={() => toggle(c.code)}
                  className="accent-accent size-4"
                />
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Age ratings by territory</legend>
          <p className="text-text-2 text-xs">
            Everywhere else uses the title’s own rating ({title.age_rating}). Profiles with an age
            limit see the title only where its rating there is within the limit.
          </p>
          {r.age_ratings.map((a, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_5rem_auto] items-end gap-2">
              <Field label="Country">
                <select
                  value={a.territory}
                  onChange={(e) => setRating(i, { territory: e.target.value })}
                  className={input}
                >
                  {countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Label">
                <input
                  value={a.label}
                  maxLength={12}
                  onChange={(e) => setRating(i, { label: e.target.value })}
                  className={input}
                />
              </Field>
              <Field label="Min age">
                <input
                  type="number"
                  min={0}
                  max={21}
                  value={a.min_age}
                  onChange={(e) => setRating(i, { min_age: Number(e.target.value) })}
                  className={input}
                />
              </Field>
              <button
                type="button"
                className={btn}
                aria-label={`Remove the rating for ${a.territory}`}
                onClick={() =>
                  setR((x) => ({ ...x, age_ratings: x.age_ratings.filter((_, n) => n !== i) }))
                }
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className={`${btn} self-start`}
            onClick={() => {
              const used = new Set(r.age_ratings.map((a) => a.territory))
              const next = countries.find((c) => !used.has(c.code))
              if (!next) return
              setR((x) => ({
                ...x,
                age_ratings: [...x.age_ratings, { territory: next.code, label: '', min_age: 0 }],
              }))
            }}
          >
            Add a rating
          </button>
        </fieldset>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">Protection</legend>
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              checked={r.drm_required}
              onChange={(e) => setR({ ...r, drm_required: e.target.checked })}
              className="accent-accent size-5"
            />
            DRM required (never offered as a web download)
          </label>
        </fieldset>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">Allowed</legend>
          {FLAGS.map((f) => (
            <label key={f.key} className="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                checked={Boolean(r[f.key])}
                onChange={(e) => setR({ ...r, [f.key]: e.target.checked })}
                className="accent-accent size-5"
              />
              {f.label}
            </label>
          ))}
        </fieldset>
        {editable && (
          <button type="submit" className={`${primary} self-start`}>
            Save rights
          </button>
        )}
      </fieldset>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </form>
  )
}

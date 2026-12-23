'use client'

import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { StudioTitle, TitleRights } from '@/lib/api/types'

import { errorText, Field, input, Notice, primary } from './kit'

const FLAGS: { key: keyof TitleRights; label: string }[] = [
  { key: 'downloads', label: 'Downloads (PWA, non-DRM)' },
  { key: 'clips', label: 'Clips' },
  { key: 'live_commentary', label: 'Live commentary' },
  { key: 'guest_playback', label: 'Guest playback (no account)' },
  { key: 'translation', label: 'Auto-translated subtitles' },
]

/** Rights editor (spec 8.16): owner, licence window, territories, tier and flags. */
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
      <fieldset disabled={!editable} className="flex flex-col gap-4">
        <Field label="Rights owner">
          <input
            value={r.owner}
            onChange={(e) => setR({ ...r, owner: e.target.value })}
            className={input}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Licence starts">
            <input
              type="date"
              value={r.licence_start}
              onChange={(e) => setR({ ...r, licence_start: e.target.value })}
              className={input}
            />
          </Field>
          <Field label="Licence ends">
            <input
              type="date"
              value={r.licence_end}
              onChange={(e) => setR({ ...r, licence_end: e.target.value })}
              className={input}
            />
          </Field>
        </div>
        <Field label="Age rating" hint="Set in Details; playback checks it against each profile.">
          <input value={title.age_rating} readOnly className={input} />
        </Field>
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

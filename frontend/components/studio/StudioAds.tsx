'use client'

import { useRef, useState } from 'react'

import { billingApi } from '@/lib/api/billing'
import type { AdDay, AdIn, AdPlacement, StudioAd } from '@/lib/api/types'

import {
  btn,
  errorText,
  Field,
  input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  useLoad,
} from './kit'

const PLACEMENT: Record<AdPlacement, string> = {
  preroll: 'Pre-roll (before the film)',
  banner: 'Poster banner (title and home pages)',
}
const STATUS: Record<StudioAd['status'], string> = {
  draft: 'Draft',
  active: 'Running',
  paused: 'Paused',
}

const blank = (placement: AdPlacement): AdIn => ({
  placement,
  name: '',
  sponsor: '',
  headline: '',
  click_url: null,
  starts_at: null,
  ends_at: null,
  weight: 1,
  seconds: 6,
  skip_after: 3,
  territories: [],
})

/** ISO → the value a datetime-local input wants (local time), and back. */
const toLocal = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null)

function AdForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: AdIn
  onSave: (body: AdIn) => Promise<void>
  onCancel: () => void
}) {
  const [f, setF] = useState<AdIn>(initial)
  const [territories, setTerritories] = useState(initial.territories.join(', '))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof AdIn>(k: K, v: AdIn[K]) => setF((x) => ({ ...x, [k]: v }))
  const preroll = f.placement === 'preroll'
  return (
    <form
      aria-label="Ad details"
      className="bg-surface-2 grid gap-3 rounded-2xl p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setError('')
        const codes = territories
          .split(/[\s,]+/)
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
        onSave({ ...f, territories: codes }).catch((err: unknown) => {
          setError(errorText(err))
          setBusy(false)
        })
      }}
    >
      <Field label="Name (only in Studio)">
        <input
          className={input}
          required
          maxLength={120}
          value={f.name}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>
      <Field label="Sponsor shown to viewers">
        <input
          className={input}
          required
          maxLength={80}
          value={f.sponsor}
          onChange={(e) => set('sponsor', e.target.value)}
        />
      </Field>
      <Field label="Headline">
        <input
          className={input}
          maxLength={120}
          value={f.headline}
          onChange={(e) => set('headline', e.target.value)}
        />
      </Field>
      <Field label="Link (https)" hint="Leave empty to link to Premium.">
        <input
          className={input}
          type="url"
          placeholder="https://"
          value={f.click_url ?? ''}
          onChange={(e) => set('click_url', e.target.value || null)}
        />
      </Field>
      <Field label="Starts">
        <input
          className={input}
          type="datetime-local"
          value={toLocal(f.starts_at)}
          onChange={(e) => set('starts_at', fromLocal(e.target.value))}
        />
      </Field>
      <Field label="Ends">
        <input
          className={input}
          type="datetime-local"
          value={toLocal(f.ends_at)}
          onChange={(e) => set('ends_at', fromLocal(e.target.value))}
        />
      </Field>
      <Field label="Weight" hint="How often it is picked against the other running ads (1–10).">
        <input
          className={input}
          type="number"
          min={1}
          max={10}
          value={f.weight}
          onChange={(e) => set('weight', Number(e.target.value) || 1)}
        />
      </Field>
      <Field label="Countries" hint="Two-letter codes, comma separated. Empty: everywhere.">
        <input
          className={input}
          value={territories}
          onChange={(e) => setTerritories(e.target.value)}
        />
      </Field>
      {preroll && (
        <>
          <Field label="Length (seconds)" hint="3 to 15.">
            <input
              className={input}
              type="number"
              min={3}
              max={15}
              value={f.seconds}
              onChange={(e) => set('seconds', Number(e.target.value) || 3)}
            />
          </Field>
          <Field label="Skippable after (seconds)" hint="0 to 5, and no more than its length.">
            <input
              className={input}
              type="number"
              min={0}
              max={Math.min(5, f.seconds)}
              value={f.skip_after}
              onChange={(e) => set('skip_after', Number(e.target.value) || 0)}
            />
          </Field>
        </>
      )}
      {error && (
        <div className="sm:col-span-2">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className={primary} disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className={btn} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function Stats({ ad }: { ad: StudioAd }) {
  const days = useLoad<AdDay[]>(() => billingApi.adStats(ad.id, 30), ad.id)
  if (days.error) return <LoadError message={days.error} onRetry={days.reload} />
  if (!days.data) return <Loading label="Loading results" />
  const shown = days.data.filter((d) => d.impressions || d.clicks)
  return shown.length === 0 ? (
    <p className="text-text-2 text-sm">No views in the last 30 days.</p>
  ) : (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Daily results for {ad.name}</caption>
      <thead className="text-text-2">
        <tr>
          <th className="py-1 font-medium">Day</th>
          <th className="py-1 font-medium">Seen</th>
          <th className="py-1 font-medium">Clicks</th>
          {ad.placement === 'preroll' && (
            <>
              <th className="py-1 font-medium">Skipped</th>
              <th className="py-1 font-medium">Watched to the end</th>
            </>
          )}
        </tr>
      </thead>
      <tbody>
        {shown.map((d) => (
          <tr key={d.day} className="border-border border-t">
            <td className="py-1">{d.day}</td>
            <td className="py-1">{d.impressions}</td>
            <td className="py-1">{d.clicks}</td>
            {ad.placement === 'preroll' && (
              <>
                <td className="py-1">{d.skips}</td>
                <td className="py-1">{d.completes}</td>
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function AdRow({ ad, onChanged }: { ad: StudioAd; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [stats, setStats] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      onChanged()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const thumb = ad.images['600'] ?? ad.images['640'] ?? Object.values(ad.images)[0]
  const t = ad.last_30_days
  return (
    <li className="bg-surface flex flex-col gap-3 rounded-2xl p-4" data-testid="studio-ad">
      <div className="flex flex-wrap items-start gap-4">
        <div className="bg-surface-2 grid aspect-[3/1] w-48 shrink-0 place-items-center overflow-hidden rounded-xl">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumb} alt="" className="size-full object-cover" />
          ) : (
            <span className="text-muted px-2 text-center text-xs">
              {ad.image_status === 'processing' ? 'Preparing picture…' : 'No picture yet'}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">
            {ad.name} <span className="text-text-2 font-normal">· {STATUS[ad.status]}</span>
          </p>
          <p className="text-text-2">
            {PLACEMENT[ad.placement]} · {ad.sponsor}
            {ad.placement === 'preroll' ? ` · ${ad.seconds}s, skip after ${ad.skip_after}s` : ''}
          </p>
          <p className="text-muted">
            Last 30 days: {t.impressions} seen · {t.clicks} clicks
            {ad.placement === 'preroll' ? ` · ${t.skips} skipped` : ''}
          </p>
          {ad.image_status === 'failed' && (
            <Notice kind="error">Picture refused: {ad.image_error}</Notice>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ad.status === 'active' ? (
          <button
            type="button"
            className={btn}
            disabled={busy}
            onClick={() => void act(() => billingApi.updateAd(ad.id, { status: 'paused' }))}
          >
            Pause
          </button>
        ) : (
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => void act(() => billingApi.updateAd(ad.id, { status: 'active' }))}
          >
            Start running
          </button>
        )}
        <button
          type="button"
          className={btn}
          onClick={() => setEditing((e) => !e)}
          aria-expanded={editing}
        >
          Edit
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => file.current?.click()}>
          {thumb ? 'Replace picture' : 'Add picture'}
        </button>
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          aria-label={`Picture for ${ad.name}`}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            if (f.size > 2 * 1024 * 1024) {
              setError('Pictures can be up to 2 MB.')
              return
            }
            void act(() => billingApi.uploadAdImage(ad.id, f))
          }}
        />
        <button
          type="button"
          className={btn}
          onClick={() => setStats((s) => !s)}
          aria-expanded={stats}
        >
          Results
        </button>
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Delete “${ad.name}”? Its results go with it.`)) {
              void act(() => billingApi.deleteAd(ad.id))
            }
          }}
        >
          Delete
        </button>
      </div>
      <p className="text-muted text-xs">
        Picture: JPEG, PNG or WebP up to 2 MB, at least{' '}
        {ad.placement === 'banner' ? '1200×400 (3:1)' : '1280×720 (16:9)'}; we crop and convert it.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {editing && (
        <AdForm
          initial={ad}
          onCancel={() => setEditing(false)}
          onSave={async (body) => {
            const { placement: _p, ...patch } = body
            void _p
            await billingApi.updateAd(ad.id, patch)
            setEditing(false)
            onChanged()
          }}
        />
      )}
      {stats && <Stats ad={ad} />}
    </li>
  )
}

/**
 * Studio → Ads (D-111): our own house and sponsor slots on the free tier. A short skippable
 * pre-roll before the film (never during it, never in parties) and a poster banner.
 */
export function StudioAds() {
  const ads = useLoad<StudioAd[]>(() => billingApi.ads(), 'ads')
  const [creating, setCreating] = useState<AdPlacement | null>(null)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Ads"
        description="Free-tier house and sponsor slots. Premium members and kids profiles never see them. An ad network can be added later behind the same slots."
        actions={
          <>
            <button type="button" className={btn} onClick={() => setCreating('banner')}>
              New banner
            </button>
            <button type="button" className={btn} onClick={() => setCreating('preroll')}>
              New pre-roll
            </button>
          </>
        }
      />
      {creating && (
        <AdForm
          initial={blank(creating)}
          onCancel={() => setCreating(null)}
          onSave={async (body) => {
            await billingApi.createAd(body)
            setCreating(null)
            ads.reload()
          }}
        />
      )}
      {ads.error ? (
        <LoadError message={ads.error} onRetry={ads.reload} />
      ) : !ads.data ? (
        <Loading label="Loading ads" />
      ) : ads.data.length === 0 ? (
        <p className="bg-surface rounded-2xl p-5">No ads yet. New ones start as drafts.</p>
      ) : (
        (['preroll', 'banner'] as const).map((placement) => {
          const list = ads.data!.filter((a) => a.placement === placement)
          return list.length ? (
            <section
              key={placement}
              aria-label={PLACEMENT[placement]}
              className="flex flex-col gap-3"
            >
              <h2 className="font-semibold">{PLACEMENT[placement]}</h2>
              <ul className="flex flex-col gap-3">
                {list.map((a) => (
                  <AdRow key={a.id} ad={a} onChanged={ads.reload} />
                ))}
              </ul>
            </section>
          ) : null
        })
      )}
    </div>
  )
}

'use client'

import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import { CinemaHall } from '@/components/3d/CinemaHall'
import { DetailModal } from '@/components/3d/DetailModal'
import { HeroStage } from '@/components/3d/HeroStage'
import { LazyOrb } from '@/components/3d/LazyOrb'
import { Orb } from '@/components/3d/Orb'
import { PartyTicket } from '@/components/3d/PartyTicket'
import { Poster3D } from '@/components/3d/Poster3D'
import { Top10Coverflow } from '@/components/3d/Top10Coverflow'
import { type ArtSeed, rasterUrl } from '@/lib/art'
import { useMotionPolicy, useWebGLCapable } from '@/lib/hooks/useMotionPolicy'
import { requestOrientationPermission } from '@/lib/hooks/useTilt'
import {
  DATA_MODES,
  DATA_MODE_LABELS,
  type DataMode,
  rehydratePreferences,
  usePreferences,
} from '@/lib/store/preferences'

import { HERO_ITEMS, MISSING_ART, SAMPLE_ART, SYNOPSES, seedBySlug } from './data'

const noopSubscribe = () => () => {}

type Scene3D = 'none' | 'orb' | 'hall'

const href = (seed: ArtSeed) => `/title/${seed.slug}`
// Sample party codes for the ticket demo only. Real codes are issued and checked by the server.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function sampleCode(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
  return `GLOW-${chars.slice(0, 4)}-${chars.slice(4)}`
}

export function Gallery() {
  useEffect(rehydratePreferences, [])
  const policy = useMotionPolicy()
  const webgl = useWebGLCapable()
  const dataMode = usePreferences((s) => s.dataMode)
  const setDataMode = usePreferences((s) => s.setDataMode)
  const reduceMotion = usePreferences((s) => s.reduceMotion)
  const setReduceMotion = usePreferences((s) => s.setReduceMotion)
  const deviceTilt = usePreferences((s) => s.deviceTilt)
  const setDeviceTilt = usePreferences((s) => s.setDeviceTilt)

  const [scene3D, setScene3D] = useState<Scene3D>('none')
  const [lastAction, setLastAction] = useState('')
  const [myList, setMyList] = useState<ReadonlySet<string>>(new Set())
  const [open, setOpen] = useState<{ seed: ArtSeed; layoutId: string } | null>(null)
  const [code, setCode] = useState('GLOW-K7QM-4XT9')

  const origin = useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => '',
  )
  const joinUrl = `${origin}/parties?code=${encodeURIComponent(code)}`

  const log = (message: string) => setLastAction(message)
  const toggleList = useCallback((seed: ArtSeed) => {
    setMyList((prev) => {
      const next = new Set(prev)
      if (next.has(seed.slug)) next.delete(seed.slug)
      else next.add(seed.slug)
      return next
    })
  }, [])
  const opener = (prefix: string) => (seed: ArtSeed) =>
    setOpen({ seed, layoutId: `${prefix}-${seed.slug}` })

  const enableDeviceTilt = async (value: boolean) => {
    if (value && !(await requestOrientationPermission())) {
      log('Motion sensor permission was not granted')
      return
    }
    setDeviceTilt(value)
  }

  return (
    <div className="pb-24" data-ready={origin ? 'true' : 'false'}>
      <h1 className="sr-only">Component gallery</h1>

      <HeroStage
        items={HERO_ITEMS}
        href={href}
        onPlay={(s) => log(`Play: ${s.title}`)}
        onMoreInfo={opener('hero')}
        onToggleList={toggleList}
        onWatchTogether={(s) => log(`Watch together: ${s.title}`)}
        isInList={(s) => myList.has(s.slug)}
        reactions={['😂', '😱', '🔥', '😭', '👏']}
      />

      <div className="page-gutter mx-auto flex max-w-7xl flex-col gap-16 pt-10">
        <section
          aria-labelledby="controls"
          className="border-border bg-surface rounded-[var(--radius-lg)] border p-5"
        >
          <h2 id="controls" className="text-xl font-bold">
            Gallery controls{' '}
            <span className="text-muted text-sm font-normal">(development only)</span>
          </h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-text-2">Data mode</span>
              <select
                value={dataMode}
                onChange={(e) => setDataMode(e.target.value as DataMode)}
                className="bg-surface-2 border-border-strong min-h-11 rounded-md border px-3"
              >
                {DATA_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {DATA_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
            </label>
            <Toggle label="Reduce motion" checked={reduceMotion} onChange={setReduceMotion} />
            <Toggle
              label="Tilt with phone motion (touch devices)"
              checked={deviceTilt}
              onChange={(v) => void enableDeviceTilt(v)}
            />
            <fieldset className="flex flex-col gap-1.5 text-sm">
              <legend className="text-text-2 mb-1.5">WebGL scene (one at a time)</legend>
              {(['none', 'orb', 'hall'] as const).map((s) => (
                <label key={s} className="flex min-h-8 items-center gap-2">
                  <input
                    type="radio"
                    name="scene3d"
                    checked={scene3D === s}
                    onChange={() => setScene3D(s)}
                  />
                  {s === 'none' ? 'None (CSS only)' : s === 'orb' ? 'Glow orb' : 'Cinema hall'}
                </label>
              ))}
            </fieldset>
          </div>
          <dl
            className="text-muted mt-5 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4"
            data-testid="policy"
          >
            <Fact term="Reduced motion" value={policy.reduced} />
            <Fact term="Data Saver in effect" value={policy.saver} />
            <Fact term="Pointer tilt" value={policy.pointerTilt} />
            <Fact term="WebGL scenes allowed" value={webgl} />
          </dl>
          <p
            role="status"
            className="text-gold-text mt-3 min-h-6 text-sm"
            data-testid="last-action"
          >
            {lastAction}
          </p>
        </section>

        <GallerySection id="posters" title="Poster3D variants">
          <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-4">
            <Labelled label="card16x9 · resume progress">
              <Poster3D
                seed={seedBySlug('neon-overtime')}
                variant="card16x9"
                href={href(seedBySlug('neon-overtime'))}
                onOpen={opener('card')}
                layoutId="card-neon-overtime"
                progress={0.42}
                reason="Because you watched Okada Kings"
                onPlay={(s) => log(`Resume: ${s.title}`)}
                onToggleList={toggleList}
                inList={myList.has('neon-overtime')}
              />
            </Labelled>
            <Labelled label="poster2x3 · new, rating">
              <div className="w-44">
                <Poster3D
                  seed={seedBySlug('harmattan-letters')}
                  variant="poster2x3"
                  href={href(seedBySlug('harmattan-letters'))}
                  onOpen={opener('poster')}
                  layoutId="poster-harmattan-letters"
                  isNew
                  rating={4.6}
                  onPlay={(s) => log(`Play: ${s.title}`)}
                  onToggleList={toggleList}
                  inList={myList.has('harmattan-letters')}
                />
              </div>
            </Labelled>
            <Labelled label="top10 · rank numeral">
              <div className="w-48">
                <Poster3D
                  seed={seedBySlug('saffron-rhythm')}
                  variant="top10"
                  rank={2}
                  href={href(seedBySlug('saffron-rhythm'))}
                  onOpen={opener('rank')}
                  layoutId="rank-saffron-rhythm"
                />
              </div>
            </Labelled>
            <Labelled label="moment · live reaction meter">
              <Poster3D
                seed={seedBySlug('the-tide-keepers')}
                variant="moment"
                href={href(seedBySlug('the-tide-keepers'))}
                onOpen={opener('moment')}
                layoutId="moment-the-tide-keepers"
                liveCount={842}
                momentAt="1:12:04"
                reactionLevel={0.72}
              />
            </Labelled>
            <Labelled label="hero">
              <div className="w-56">
                <Poster3D
                  seed={seedBySlug('fog-over-camden')}
                  variant="hero"
                  href={href(seedBySlug('fog-over-camden'))}
                  onOpen={opener('herocard')}
                  layoutId="herocard-fog-over-camden"
                  liveCount={1_240}
                />
              </div>
            </Labelled>
            <Labelled label="Missing artwork · fallback">
              <div className="w-44" data-testid="fallback-demo">
                <Poster3D seed={MISSING_ART} variant="poster2x3" href={href(MISSING_ART)} />
              </div>
            </Labelled>
          </div>
        </GallerySection>

        <Top10Coverflow
          title="Top 10 coverflow (8 sample titles)"
          items={SAMPLE_ART.map((seed, i) => ({ seed, rank: i + 1 }))}
          href={href}
          onOpen={opener('top10')}
        />

        <GallerySection id="orbs" title="Afterglow orb">
          <div className="flex flex-wrap items-center gap-10">
            <Labelled label="CSS · idle">
              <Orb size={120} />
            </Labelled>
            <Labelled label="CSS · listening, waveforms">
              <Orb size={120} state="listening" waveforms />
            </Labelled>
            <Labelled label="CSS · speaking">
              <Orb size={120} state="speaking" waveforms />
            </Labelled>
            <Labelled
              label={
                scene3D === 'orb'
                  ? 'WebGL when capable, else CSS'
                  : 'Select "Glow orb" above for WebGL'
              }
            >
              <LazyOrb size={140} state="listening" waveforms allow3D={scene3D === 'orb'} />
            </Labelled>
          </div>
        </GallerySection>

        <GallerySection id="hall" title="Cinema hall">
          <CinemaHall
            allow3D={scene3D === 'hall'}
            className="min-h-[26rem] rounded-[var(--radius-xl)]"
            screenImage={rasterUrl('saffron-rhythm', 'backdrop', 1280, 'webp')}
          >
            <div className="flex min-h-[26rem] flex-col items-center justify-end gap-4 px-6 pb-10 text-center">
              <p className="font-display max-w-xl text-3xl font-extrabold text-balance drop-shadow-[0_4px_18px_rgb(0_0_0/0.9)] sm:text-4xl">
                Every film hits harder when you&apos;re not alone.
              </p>
            </div>
          </CinemaHall>
        </GallerySection>

        <GallerySection id="ticket" title="Hosting ticket">
          <p className="text-muted mb-4 text-sm">
            Codes here are local samples. Real party codes are issued and validated by the server.
          </p>
          <PartyTicket
            seed={seedBySlug('okada-kings')}
            code={code}
            startsAt="Tonight, 8:30 PM"
            joinUrl={joinUrl}
            onRegenerate={() => {
              setCode(sampleCode())
              log('Sample code regenerated')
            }}
            back={<TicketControls onChange={log} />}
          />
        </GallerySection>
      </div>

      <DetailModal
        seed={open?.seed ?? null}
        layoutId={open?.layoutId}
        onClose={() => setOpen(null)}
      >
        {open ? (
          <>
            <p className="text-text-2 relative">
              {SYNOPSES[open.seed.slug] ?? 'Artwork fallback demo.'}
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => log(`Play: ${open.seed.title}`)}
                className="bg-accent hover:bg-accent-hover text-text inline-flex min-h-12 items-center rounded-full px-7 font-semibold"
              >
                Play
              </button>
              <button
                type="button"
                onClick={() => toggleList(open.seed)}
                aria-pressed={myList.has(open.seed.slug)}
                className="border-border-strong text-text inline-flex min-h-12 items-center rounded-full border px-6 font-semibold"
              >
                {myList.has(open.seed.slug) ? '✓ My list' : '+ My list'}
              </button>
            </div>
          </>
        ) : null}
      </DetailModal>
    </div>
  )
}

function TicketControls({ onChange }: { onChange: (message: string) => void }) {
  const [locked, setLocked] = useState(false)
  const [approve, setApprove] = useState(true)
  const [expiry, setExpiry] = useState('end')
  return (
    <div className="flex flex-col gap-3 text-sm">
      <label className="flex flex-col gap-1">
        <span className="text-text-2">Code expires</span>
        <select
          value={expiry}
          onChange={(e) => {
            setExpiry(e.target.value)
            onChange(`Expiry: ${e.target.options[e.target.selectedIndex]?.text ?? ''}`)
          }}
          className="bg-surface-2 border-border-strong min-h-11 rounded-md border px-3"
        >
          <option value="end">When the party ends</option>
          <option value="1h">In 1 hour</option>
          <option value="start">When the film starts</option>
        </select>
      </label>
      <Toggle
        label="Lock party"
        checked={locked}
        onChange={(v) => {
          setLocked(v)
          onChange(v ? 'Party locked' : 'Party unlocked')
        }}
      />
      <Toggle
        label="Approve code joins"
        checked={approve}
        onChange={(v) => {
          setApprove(v)
          onChange(v ? 'Code joins need approval' : 'Code joins are automatic')
        }}
      />
    </div>
  )
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-accent size-5 shrink-0"
      />
      <span className="text-text-2">{label}</span>
    </label>
  )
}

function Fact({ term, value }: { term: string; value: boolean }) {
  return (
    <div className="flex gap-2">
      <dt>{term}:</dt>
      <dd className="text-text">{value ? 'yes' : 'no'}</dd>
    </div>
  )
}

function GallerySection({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: ReactNode
}) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-6 text-xl font-bold sm:text-2xl">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="flex flex-col gap-3">
      {children}
      <figcaption className="text-muted mt-2 text-xs">{label}</figcaption>
    </figure>
  )
}

'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'

import type {
  LanguageOption,
  PlaybackRendition,
  SubtitleSource,
  SubtitleTrack,
  VideoCodec,
} from '@/lib/api/types'
import { MODE_DESCRIPTIONS, modeEstimate } from '@/lib/player/quality'
import { DATA_MODE_LABELS, DATA_MODES, type DataMode } from '@/lib/store/preferences'

import type { StreamTrack } from './useStream'

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

const SOURCE_RANK: Record<SubtitleSource, number> = { official: 0, reviewed: 1, auto: 2 }
const SOURCE_NOTE: Record<SubtitleSource, string | null> = {
  official: null,
  reviewed: 'Auto-generated, reviewed',
  auto: 'Auto-generated',
}

/** CC menu order (spec 7.4): official, then human-reviewed auto, then auto; then by name. */
export function sortTracks(tracks: readonly SubtitleTrack[]): SubtitleTrack[] {
  return [...tracks].sort(
    (a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.label.localeCompare(b.label),
  )
}

function Panel({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Focus the selected option so arrow keys move within the group straight away.
    const el =
      ref.current?.querySelector<HTMLElement>('input:checked') ??
      ref.current?.querySelector<HTMLElement>('input, button')
    el?.focus()
  }, [])
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
      className="bg-surface/95 border-border absolute right-3 bottom-24 z-10 max-h-[min(70dvh,30rem)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl border p-2 shadow-2xl backdrop-blur-md sm:right-6"
    >
      {children}
    </div>
  )
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="py-1">
      <legend className="text-muted px-3 pt-2 pb-1 text-xs font-semibold tracking-wide uppercase">
        {legend}
      </legend>
      {children}
    </fieldset>
  )
}

function Option({
  name,
  checked,
  onChange,
  label,
  note,
}: {
  name: string
  checked: boolean
  onChange: () => void
  label: string
  note?: string | null
}) {
  return (
    <label className="has-focus-visible:outline-accent flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 outline-offset-[-2px] hover:bg-white/8 has-checked:bg-white/10 has-focus-visible:outline-2">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="sr-only" />
      <span
        aria-hidden="true"
        className={`grid size-4 shrink-0 place-items-center rounded-full border ${checked ? 'border-accent' : 'border-white/40'}`}
      >
        {checked && <span className="bg-accent size-2 rounded-full" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-text text-sm font-medium">{label}</span>
        {note && <span className="text-muted text-xs">{note}</span>}
      </span>
    </label>
  )
}

export interface CaptionsPanelProps {
  tracks: readonly SubtitleTrack[]
  selected: string | null
  onSelect: (language: string | null) => void
  translatable: readonly LanguageOption[]
  /** Language currently being translated, if any. */
  preparing: string | null
  onTranslate: (language: string) => void
  audioTracks: readonly StreamTrack[]
  audioTrack: number
  onAudio: (index: number) => void
  onClose: () => void
}

export function CaptionsPanel(p: CaptionsPanelProps) {
  const name = useId()
  const audioName = useId()
  return (
    <Panel label="Subtitles and audio" onClose={p.onClose}>
      <Group legend="Subtitles">
        <Option
          name={name}
          checked={p.selected === null}
          onChange={() => p.onSelect(null)}
          label="Off"
        />
        {sortTracks(p.tracks).map((t) => (
          <Option
            key={t.language}
            name={name}
            checked={p.selected === t.language}
            onChange={() => p.onSelect(t.language)}
            label={t.label}
            note={SOURCE_NOTE[t.source]}
          />
        ))}
      </Group>
      {p.translatable.length > 0 && (
        <div className="border-border border-t py-1">
          <p className="text-muted px-3 pt-2 pb-1 text-xs font-semibold tracking-wide uppercase">
            More languages
          </p>
          <p className="text-muted px-3 pb-2 text-xs">
            Translated automatically on request. Playback carries on while they are prepared.
          </p>
          <ul>
            {p.translatable.map((l) => (
              <li key={l.language}>
                <button
                  type="button"
                  onClick={() => p.onTranslate(l.language)}
                  disabled={p.preparing !== null}
                  aria-describedby={p.preparing === l.language ? `${name}-preparing` : undefined}
                  className="focus-visible:outline-accent flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 text-left text-sm font-medium outline-offset-[-2px] hover:bg-white/8 disabled:cursor-default disabled:opacity-60"
                >
                  <span>{l.label}</span>
                  {p.preparing === l.language && (
                    <span id={`${name}-preparing`} className="text-gold-text text-xs">
                      Preparing…
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {p.audioTracks.length > 0 && (
        <div className="border-border border-t">
          <Group legend="Audio">
            {p.audioTracks.map((t, i) => (
              <Option
                key={`${t.lang}-${t.name}`}
                name={audioName}
                checked={p.audioTrack === i}
                onChange={() => p.onAudio(i)}
                label={t.name}
              />
            ))}
          </Group>
        </div>
      )}
    </Panel>
  )
}

export interface SettingsPanelProps {
  mode: DataMode
  onMode: (mode: DataMode) => void
  saverHint: boolean
  renditions: readonly PlaybackRendition[]
  codec: VideoCodec | null
  /** Rendition playing now, when the engine reports it. */
  playingHeight: number | null
  /** The browser's own HLS picks renditions itself; caps cannot be applied there. */
  nativeEngine: boolean
  rate: number
  onRate: (rate: number) => void
  onClose: () => void
}

export function SettingsPanel(p: SettingsPanelProps) {
  const name = useId()
  const speedName = useId()
  const codec = p.codec ?? 'h264'
  return (
    <Panel label="Quality and speed" onClose={p.onClose}>
      <Group legend="Quality and data">
        {DATA_MODES.map((mode) => {
          const estimate = modeEstimate(p.renditions, codec, mode, p.saverHint)
          return (
            <Option
              key={mode}
              name={name}
              checked={p.mode === mode}
              onChange={() => p.onMode(mode)}
              label={DATA_MODE_LABELS[mode]}
              note={[MODE_DESCRIPTIONS[mode], estimate].filter(Boolean).join(' · ')}
            />
          )
        })}
        <p className="text-muted px-3 pt-1 pb-2 text-xs" data-testid="quality-status">
          {p.nativeEngine
            ? 'This browser picks the stream quality itself, so the data mode cannot cap it here.'
            : p.playingHeight
              ? `Playing ${p.playingHeight}p (${codec === 'av1' ? 'AV1' : 'H.264'}). Estimates come from this stream's measured bitrates.`
              : "Estimates come from this stream's measured bitrates."}
        </p>
      </Group>
      <div className="border-border border-t">
        <Group legend="Speed">
          <div className="grid grid-cols-3 gap-1 px-1">
            {SPEEDS.map((r) => (
              <label
                key={r}
                className="has-focus-visible:outline-accent has-checked:text-text flex min-h-11 cursor-pointer items-center justify-center rounded-xl text-sm font-medium outline-offset-[-2px] hover:bg-white/8 has-checked:bg-white/15 has-focus-visible:outline-2"
              >
                <input
                  type="radio"
                  name={speedName}
                  checked={p.rate === r}
                  onChange={() => p.onRate(r)}
                  className="sr-only"
                />
                {r === 1 ? 'Normal' : `${r}×`}
              </label>
            ))}
          </div>
        </Group>
      </div>
    </Panel>
  )
}

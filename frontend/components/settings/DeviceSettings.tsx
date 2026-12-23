'use client'

import { useEffect, useSyncExternalStore } from 'react'

import { api } from '@/lib/api/client'
import { languageChoices } from '@/lib/languages'
import { requestOrientationPermission } from '@/lib/orientation'
import { MODE_DESCRIPTIONS } from '@/lib/player/quality'
import { refreshSession, useSession } from '@/lib/session'
import {
  DATA_MODES,
  DATA_MODE_LABELS,
  rehydratePreferences,
  usePreferences,
  type DataMode,
} from '@/lib/store/preferences'
import {
  APP_LANGUAGES,
  APP_LANGUAGE_NAMES,
  captionClasses,
  rehydrateSettings,
  useSettings,
  type AppLanguage,
  type CaptionBackground,
  type CaptionSize,
} from '@/lib/store/settings'

import { Choice, Section, Toggle } from './controls'

const LANGUAGES = languageChoices()

/** True once both device stores have loaded from storage (until then, show placeholders). */
function useDeviceStoresReady(): boolean {
  useEffect(() => {
    rehydratePreferences()
    rehydrateSettings()
  }, [])
  return useSyncExternalStore(
    (onChange) => {
      const a = usePreferences.persist.onFinishHydration(onChange)
      const b = useSettings.persist.onFinishHydration(onChange)
      return () => {
        a()
        b()
      }
    },
    () => usePreferences.persist.hasHydrated() && useSettings.persist.hasHydrated(),
    () => false,
  )
}

function Placeholder() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      {[0, 1, 2].map((i) => (
        <span key={i} className="bg-surface-2 h-14 animate-pulse rounded-2xl" />
      ))}
    </div>
  )
}

export function PlaybackSection() {
  const ready = useDeviceStoresReady()
  const { info } = useSession()
  const dataMode = usePreferences((s) => s.dataMode)
  const setDataMode = usePreferences((s) => s.setDataMode)
  const settings = useSettings()

  const chooseMode = (mode: DataMode) => {
    setDataMode(mode)
    // A profile keeps its data mode, so another device it signs in on starts the same way.
    const profile = info.profile
    if (profile) {
      api
        .updateProfile(profile.id, { data_mode: mode })
        .then(() => refreshSession())
        .catch(() => undefined)
    }
  }

  return (
    <Section
      id="playback"
      title="Playback and data"
      description="The player shows how much data each mode uses per hour for the title you’re watching."
    >
      {!ready ? (
        <Placeholder />
      ) : (
        <>
          <Choice
            legend="Data mode"
            value={dataMode}
            onChange={chooseMode}
            options={DATA_MODES.map((m) => ({
              value: m,
              label: DATA_MODE_LABELS[m],
              description: MODE_DESCRIPTIONS[m],
            }))}
          />
          <Toggle
            label="Play the next episode automatically"
            description="A countdown starts when the credits roll."
            checked={settings.autoplayNext}
            onChange={(v) => settings.set({ autoplayNext: v })}
          />
          <Toggle
            label="Autoplay previews"
            description="Muted trailer previews on title pages. Always off in Data Saver and with reduced motion."
            checked={settings.autoplayPreviews}
            onChange={(v) => settings.set({ autoplayPreviews: v })}
          />
        </>
      )}
    </Section>
  )
}

export function SubtitlesSection() {
  const ready = useDeviceStoresReady()
  const settings = useSettings()
  return (
    <Section
      id="subtitles"
      title="Subtitles"
      description="Turned on automatically when a title has your language. Choosing subtitles in the player changes this too."
    >
      {!ready ? (
        <Placeholder />
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="subtitle-language" className="font-medium">
              Default subtitles
            </label>
            <select
              id="subtitle-language"
              value={settings.subtitleLanguage ?? ''}
              onChange={(e) => settings.set({ subtitleLanguage: e.target.value || null })}
              className="bg-surface-2 border-border text-text min-h-12 rounded-xl border px-3"
            >
              <option value="">Off</option>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <Choice<CaptionSize>
            legend="Text size"
            value={settings.captionSize}
            onChange={(v) => settings.set({ captionSize: v })}
            columns={3}
            options={[
              { value: 'default', label: 'Standard' },
              { value: 'large', label: 'Large' },
              { value: 'larger', label: 'Larger' },
            ]}
          />
          <Choice<CaptionBackground>
            legend="Background"
            value={settings.captionBackground}
            onChange={(v) => settings.set({ captionBackground: v })}
            columns={3}
            options={[
              { value: 'solid', label: 'Solid' },
              { value: 'translucent', label: 'See-through' },
              { value: 'none', label: 'Outline only' },
            ]}
          />
          <figure
            aria-label="Subtitle preview"
            className="relative grid h-36 place-items-end overflow-hidden rounded-2xl p-4"
            style={{
              background:
                'linear-gradient(160deg, #3b2a1f 0%, #6e3b22 40%, #d4af75 75%, #1b1b1b 100%)',
            }}
          >
            <p
              data-testid="caption-preview"
              className={`mx-auto rounded-md px-3 py-1.5 text-center leading-snug font-medium ${captionClasses(settings.captionSize, settings.captionBackground)}`}
            >
              We’ll meet at the bridge when the lights come on.
            </p>
          </figure>
        </>
      )}
    </Section>
  )
}

export function LanguageAccessibilitySection() {
  const ready = useDeviceStoresReady()
  const settings = useSettings()
  const reduceMotion = usePreferences((s) => s.reduceMotion)
  const setReduceMotion = usePreferences((s) => s.setReduceMotion)
  const deviceTilt = usePreferences((s) => s.deviceTilt)
  const setDeviceTilt = usePreferences((s) => s.setDeviceTilt)
  return (
    <Section id="accessibility" title="Language and accessibility">
      {!ready ? (
        <Placeholder />
      ) : (
        <>
          <Choice<AppLanguage>
            legend="App language"
            value={settings.appLanguage}
            onChange={(v) => settings.set({ appLanguage: v })}
            columns={2}
            options={APP_LANGUAGES.map((l) => ({ value: l, label: APP_LANGUAGE_NAMES[l] }))}
          />
          {settings.appLanguage !== 'en' && (
            <p className="text-text-2 -mt-2 text-sm">
              Afterglow’s screens are in English for now. Your choice is saved, and the app switches
              to {APP_LANGUAGE_NAMES[settings.appLanguage]} when its translation is ready.
            </p>
          )}
          <Toggle
            label="Reduce motion"
            description="No tilt, particles, auto-rotation or autoplay; transitions become fades."
            checked={reduceMotion}
            onChange={setReduceMotion}
          />
          <Toggle
            label="Larger subtitles"
            description="Subtitles one size up. More sizes under Subtitles."
            checked={settings.captionSize !== 'default'}
            onChange={(v) => settings.set({ captionSize: v ? 'large' : 'default' })}
          />
          <Toggle
            label="Tilt artwork with your phone"
            description="Uses the motion sensor on phones and tablets. Your browser may ask first."
            checked={deviceTilt}
            onChange={(v) => {
              if (!v) return setDeviceTilt(false)
              void requestOrientationPermission().then(setDeviceTilt)
            }}
          />
        </>
      )}
    </Section>
  )
}

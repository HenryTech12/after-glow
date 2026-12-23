'use client'

import { useSyncExternalStore } from 'react'

import { UI_LANGUAGE_KEY, UI_LANGUAGES, type UiLanguage } from '@/lib/i18n/landing'

const listeners = new Set<() => void>()
const read = (): UiLanguage => {
  const v = document.documentElement.getAttribute('data-lang')
  return UI_LANGUAGES.some((l) => l.code === v) ? (v as UiLanguage) : 'en'
}

/** Language picker for the marketing pages (spec 8.1). */
export function LanguagePicker() {
  const lang = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    read,
    () => 'en' as UiLanguage,
  )
  return (
    <label className="flex items-center">
      <span className="sr-only">Language</span>
      <select
        value={lang}
        onChange={(e) => {
          const v = e.target.value as UiLanguage
          const d = document.documentElement
          d.setAttribute('data-lang', v)
          d.lang = v
          try {
            localStorage.setItem(UI_LANGUAGE_KEY, v)
          } catch {
            // Private mode: the choice lasts for this page.
          }
          listeners.forEach((l) => l())
        }}
        className="bg-surface/70 border-border min-h-11 rounded-full border px-3 text-sm"
      >
        {UI_LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  )
}

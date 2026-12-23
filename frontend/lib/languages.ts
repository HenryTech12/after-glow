// Display names for language codes. Kept apart from lib/catalogue so first-route pages
// that only need artwork and metadata helpers do not carry it.
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  pcm: 'Nigerian Pidgin',
  yo: 'Yorùbá',
  ha: 'Hausa',
  ig: 'Igbo',
  sw: 'Swahili',
  zu: 'isiZulu',
  fr: 'French',
  wo: 'Wolof',
  hi: 'Hindi',
  ml: 'Malayalam',
  ko: 'Korean',
  ja: 'Japanese',
  zh: 'Mandarin',
  es: 'Spanish',
  pt: 'Portuguese',
  de: 'German',
  ar: 'Arabic',
  no: 'Norwegian',
  vi: 'Vietnamese',
}

export function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code.toUpperCase()
}

/** Every language with a display name, for pickers (Settings), sorted by name. */
export function languageChoices(): { code: string; name: string }[] {
  return Object.entries(LANGUAGE_NAMES)
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

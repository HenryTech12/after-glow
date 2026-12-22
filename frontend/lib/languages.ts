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
  no: 'Norwegian',
  vi: 'Vietnamese',
}

export function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code.toUpperCase()
}

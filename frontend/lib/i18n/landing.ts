// The landing page's language picker (spec 8.1): English, Yorùbá, Hausa and Igbo. Only the
// landing hero is translated so far; the drafts below need a native speaker's review before
// launch (D-048). Every language is rendered and CSS shows the chosen one, so nothing flashes.

export const UI_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'yo', name: 'Yorùbá' },
  { code: 'ha', name: 'Hausa' },
  { code: 'ig', name: 'Igbo' },
] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]['code']
export const UI_LANGUAGE_KEY = 'afterglow:ui-language'

export const LANDING: Record<
  'headline' | 'tagline' | 'start' | 'browse' | 'email',
  Record<UiLanguage, string>
> = {
  headline: {
    en: 'Every film hits harder when you’re not alone.',
    yo: 'Gbogbo fíìmù máa ń wọni lọ́kàn jù nígbà tí o kò dá wà.',
    ha: 'Kowane fim yana ƙara taɓa zuciya idan ba kai kaɗai ba.',
    ig: 'Ihe nkiri ọ bụla na-emetụ obi karịa mgbe ị nọghị naanị gị.',
  },
  tagline: {
    en: 'Watch it. Feel it. Together.',
    yo: 'Wò ó. Rí i lára. Papọ̀.',
    ha: 'Kalla. Ji shi. Tare.',
    ig: 'Lee ya. Nwee mmetụta ya. Ọnụ.',
  },
  start: { en: 'Get started', yo: 'Bẹ̀rẹ̀', ha: 'Fara', ig: 'Malite' },
  browse: {
    en: 'Browse without an account',
    yo: 'Wò láìní àkọọ́lẹ̀',
    ha: 'Duba ba tare da asusu ba',
    ig: 'Lelee na-enweghị akaụntụ',
  },
  email: { en: 'Email address', yo: 'Àdírẹ́sì ímeèlì', ha: 'Adireshin imel', ig: 'Adreesị ozi-e' },
}

/** Pre-paint: applies the saved language (and the splash, once per browser session). */
export const marketingScript = `(function(){try{var d=document.documentElement;var l=localStorage.getItem(${JSON.stringify(UI_LANGUAGE_KEY)});if(l&&/^(en|yo|ha|ig)$/.test(l)){d.setAttribute('data-lang',l);d.lang=l}}catch(_){}})()`

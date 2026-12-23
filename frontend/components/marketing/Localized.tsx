import { LANDING, UI_LANGUAGES } from '@/lib/i18n/landing'

/** Every translation of a landing string; CSS shows the one for html[data-lang]. */
export function Localized({ k }: { k: keyof typeof LANDING }) {
  return (
    <>
      {UI_LANGUAGES.map(({ code }) => (
        <span key={code} data-l={code} lang={code}>
          {LANDING[k][code]}
        </span>
      ))}
    </>
  )
}

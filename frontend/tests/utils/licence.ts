import { onboardingApi } from '@/lib/api/onboarding'
import type { AcceptanceIn, TitleAgreement } from '@/lib/api/types'

/** Accepts the current online licence for a producer's own title (D-102), worldwide. */
export async function acceptLicence(
  titleId: string,
  change: Partial<AcceptanceIn> = {},
): Promise<TitleAgreement> {
  const { agreement, terms } = await onboardingApi.titleAgreement(titleId)
  return onboardingApi.accept(titleId, {
    agreement_version: agreement.version,
    revenue_share_pct: terms.share_pct,
    effective_from: terms.effective_from,
    licensor: 'Cee Films Ltd',
    signer_name: 'Cee Okafor',
    signer_capacity: 'Producer',
    territory_mode: 'worldwide',
    territories: [],
    term_years: 2,
    downloads: false,
    clips: true,
    guest_playback: false,
    translation: true,
    music_basis: 'original',
    music_tracks: [],
    music_confirmed: true,
    cast_consent: true,
    minors: false,
    guardian_consent: false,
    authorised: true,
    ...change,
  })
}

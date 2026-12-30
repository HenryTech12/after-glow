// Features whose backend is not built yet (D-099). The preview (mock) build keeps them so the
// whole product can be explored; a deployed build (NEXT_PUBLIC_API_MODE=live, D-093) has no mock
// to answer them, so there they are off: no link, no button, and their pages answer 404.
// NEXT_PUBLIC_API_MODE is inlined at build time, so each flag is a constant and the bundler drops
// the code behind a false one.
//
// Turn a flag on (delete its line) in the increment that builds its backend.
const PREVIEW = process.env.NEXT_PUBLIC_API_MODE !== 'live'

export const FEATURES = {
  /** Groups, group chat, debates, polls, follows, blocks and mutes, safety settings (Inc. 11). */
  community: PREVIEW,
  /** Ratings and reviews on title pages (Inc. 11). */
  reviews: PREVIEW,
  /** Clips from the player and the clip page (Inc. 14). */
  clips: PREVIEW,
  /** Offline downloads and the Downloads page (Inc. 15). */
  downloads: PREVIEW,
  /** On-demand subtitle translation (provider not chosen yet). */
  translation: PREVIEW,
  /** Food ordering with Chowdeck (P5): built, but off in a deployed build until the owner
   * turns it on with NEXT_PUBLIC_FOOD_ENABLED=true (and FOOD_ENABLED on the API, D-129). */
  food: PREVIEW || process.env.NEXT_PUBLIC_FOOD_ENABLED === 'true',
  /** Studio overview stats, audit log and the community reports queue (with Inc. 11). */
  studioInsights: PREVIEW,
} as const

export type Feature = keyof typeof FEATURES

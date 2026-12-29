// Mock playback authorization (spec 7, 8.2, 8.7). Every title plays the same original sample
// stream (scripts/make-sample-media.mjs) until real uploads exist; the session describes that
// stream's actual renditions, markers and subtitle tracks. The real API (Increment 8) signs CDN
// URLs per viewer and checks rights, territory, age and entitlement server-side.
import type {
  EpisodeRef,
  Profile,
  LanguageOption,
  PlaybackHeartbeat,
  PlaybackSession,
  SubtitleTrack,
  SubtitleTranslation,
  TitleDetail,
} from '../../lib/api/types.ts'
import { allowedFor } from './accounts.ts'
import { MockError } from './errors.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'

const SESSION_TTL_MS = 15 * 60_000
/** How long the mock "translation job" takes before the track is ready. */
export const TRANSLATION_DELAY_MS = 2_500

const LABELS: Record<string, string> = {
  en: 'English',
  fr: 'Français',
  es: 'Español',
  pt: 'Português',
  de: 'Deutsch',
}

const subsUrl = (lang: string) => `/media/sample/subs/${lang}.vtt`

/** Tracks the sample stream ships with: the original, plus one pre-generated auto track. */
const BUILT_IN: SubtitleTrack[] = [
  { language: 'en', label: LABELS.en ?? 'English', source: 'official', url: subsUrl('en') },
  { language: 'fr', label: LABELS.fr ?? 'Français', source: 'auto', url: subsUrl('fr') },
]
/** Languages the mock translator can produce on request. */
const TRANSLATABLE = ['es', 'pt', 'de']

// Translations requested in this process: key `${title_id}:${lang}` → request time. Once ready a
// translation is cached for everyone (spec 7.4), so later sessions list it as a track.
const translations = new Map<string, number>()

export class PlaybackDenied extends MockError {}

/** Who is asking: null for a guest; a signed-in caller with the profile they chose. */
export type PlaybackViewer = { profile: Profile | null } | null

/** Episodes that are out (D-079): a scheduled one stays out of reach until its time. */
function episodeRefs(title: TitleDetail): EpisodeRef[] {
  return title.seasons.flatMap((s) =>
    s.episodes
      .filter((e) => !e.releases_at)
      .map((e) => ({ id: e.id, season: s.number, number: e.number, title: e.title })),
  )
}

function readyTranslations(titleId: string, now: number): SubtitleTrack[] {
  return TRANSLATABLE.filter((lang) => {
    const at = translations.get(`${titleId}:${lang}`)
    return at !== undefined && now - at >= TRANSLATION_DELAY_MS
  }).map((lang) => ({
    language: lang,
    label: LABELS[lang] ?? lang,
    source: 'auto',
    url: subsUrl(lang),
  }))
}

/**
 * Authorizes playback of a title (and episode, for series) for the caller. Guests may play only
 * titles with the guest_playback_allowed licence flag (GUEST_NOT_ALLOWED); a signed-in caller
 * needs a profile (PROFILE_REQUIRED), and a kids profile only plays titles within its age limit
 * (TITLE_AGE_RESTRICTED). The live API also checks the licence, territory, DRM, the account
 * and the stream limit (D-075); the mock keeps to these.
 */
export function playbackSession(
  title: TitleDetail,
  episodeId: string | null,
  now = Date.now(),
  viewer: PlaybackViewer = null,
): PlaybackSession {
  if (!viewer && !title.guest_playback_allowed) {
    throw new PlaybackDenied(
      401,
      'GUEST_NOT_ALLOWED',
      'Create a free account to watch this title. Guests can play titles marked Free to watch.',
    )
  }
  if (viewer && !viewer.profile) {
    throw new PlaybackDenied(409, 'PROFILE_REQUIRED', 'Choose who is watching first.')
  }
  if (viewer && !allowedFor(viewer.profile, title.age_rating)) {
    throw new PlaybackDenied(
      403,
      'TITLE_AGE_RESTRICTED',
      `${title.title} is rated ${title.age_rating}, above this profile's age limit.`,
    )
  }
  const episodes = episodeRefs(title)
  let episode: EpisodeRef | null = null
  if (title.kind === 'series') {
    const coming = title.seasons.flatMap((s) => s.episodes).find((e) => e.id === episodeId)
    if (coming?.releases_at) {
      throw new PlaybackDenied(409, 'EPISODE_NOT_RELEASED', 'This episode isn’t out yet.', {
        releases_at: coming.releases_at,
      })
    }
    episode = episodeId ? (episodes.find((e) => e.id === episodeId) ?? null) : (episodes[0] ?? null)
    if (!episode)
      throw new PlaybackDenied(404, 'EPISODE_NOT_FOUND', 'We could not find that episode.')
  } else if (episodeId) {
    throw new PlaybackDenied(404, 'EPISODE_NOT_FOUND', 'This title has no episodes.')
  }
  const next = episode ? (episodes[episodes.indexOf(episode) + 1] ?? null) : null
  const expires = new Date(now + SESSION_TTL_MS).toISOString()
  // The mock signs nothing; the query string marks where the real signature goes.
  const sign = (url: string) => `${url}?expires=${encodeURIComponent(expires)}`
  const { h264, av1 } = SAMPLE_MEDIA.renditions
  const id = (n: number) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
  const translated = readyTranslations(title.id, now)
  const translatedLangs = new Set(translated.map((t) => t.language))
  return {
    session_id: `ps_${id(12)}`,
    session_key: id(16),
    heartbeat_sec: 60,
    token: `mock-${id(8)}`,
    title_id: title.id,
    slug: title.slug,
    title: title.title,
    kind: title.kind,
    episode,
    next_episode: next,
    duration_sec: SAMPLE_MEDIA.duration_sec,
    expires_at: expires,
    sources: [
      {
        codec: 'h264',
        url: sign('/media/sample/h264/master.m3u8'),
        codecs: 'avc1.42c01f,mp4a.40.2',
      },
      { codec: 'av1', url: sign('/media/sample/av1/master.m3u8'), codecs: 'av01.0.08M.08,opus' },
    ],
    renditions: [
      ...h264.map((r) => ({ codec: 'h264' as const, ...r })),
      ...av1.map((r) => ({ codec: 'av1' as const, ...r })),
    ],
    markers: {
      intro: [...SAMPLE_MEDIA.markers.intro],
      // A recap only makes sense from a series' second episode on.
      recap:
        episode && (episode.season > 1 || episode.number > 1)
          ? [...SAMPLE_MEDIA.markers.recap]
          : null,
      credits_start: SAMPLE_MEDIA.markers.credits_start,
    },
    thumbnails: { ...SAMPLE_MEDIA.thumbnails },
    subtitles: [...BUILT_IN, ...translated],
    translatable_languages: TRANSLATABLE.filter((l) => !translatedLangs.has(l)).map(
      (language): LanguageOption => ({ language, label: LABELS[language] ?? language }),
    ),
    audio_tracks: [{ language: 'en', label: 'English (original)' }],
    poster_url: null,
    resume_position_sec: null,
    preferences: { subtitle_language: subtitlePreference.get(viewer?.profile?.id ?? '') ?? null },
    // The plan and any pre-roll come from the billing mock (handlers.ts).
    max_height: 1080,
    premium: false,
    ad: null,
  }
}

/** The mock's copy of each profile's subtitle language (PUT /me/playback-preferences). */
export const subtitlePreference = new Map<string, string | null>()

/** A heartbeat: the session lives on and gets a fresh expiry. */
export function heartbeat(now = Date.now()): PlaybackHeartbeat {
  return {
    token: `mock-${Math.random().toString(16).slice(2, 10)}`,
    expires_at: new Date(now + SESSION_TTL_MS).toISOString(),
    heartbeat_sec: 60,
    holds_screen: true,
  }
}

/** Starts (or reports on) an on-demand subtitle translation; playback never waits for it. */
export function requestTranslation(
  title: TitleDetail,
  language: string,
  now = Date.now(),
): SubtitleTranslation {
  if (!TRANSLATABLE.includes(language)) {
    throw new PlaybackDenied(
      422,
      'SUBTITLE_LANGUAGE_UNAVAILABLE',
      'Subtitles cannot be translated into that language yet.',
    )
  }
  const key = `${title.id}:${language}`
  const startedAt = translations.get(key) ?? now
  translations.set(key, startedAt)
  const remaining = TRANSLATION_DELAY_MS - (now - startedAt)
  if (remaining > 0) {
    return {
      status: 'preparing',
      track: null,
      retry_after_sec: Math.max(1, Math.ceil(remaining / 1000)),
    }
  }
  return {
    status: 'ready',
    track: {
      language,
      label: LABELS[language] ?? language,
      source: 'auto',
      url: subsUrl(language),
    },
    retry_after_sec: null,
  }
}

/** Test helper: forget every requested translation. */
export function resetTranslations() {
  translations.clear()
}

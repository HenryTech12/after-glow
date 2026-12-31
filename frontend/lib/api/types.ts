// The /api/v1 contract the frontend relies on (spec section 14): snake_case JSON, ISO-8601 UTC,
// cursor pagination {items, next_cursor}, errors {error: {code, message, request_id}}.
// The MSW mocks implement exactly this; the FastAPI OpenAPI schema replaces it module by module
// in Phase B. Kept free of path aliases so Node can load it directly (see DECISIONS D-024).

export type TitleKind = 'movie' | 'series'
export type Quality = 'SD' | 'HD' | '4K'
export type SortOrder = 'popular' | 'newest' | 'rating' | 'title'

/** Original procedural artwork, addressed by key: /art/{key}/{aspect}-{file}. */
export interface Artwork {
  key: string
  kicker?: string
  scene?: 'hills' | 'city' | 'sea' | 'neon' | 'desert' | 'forest'
  subject?: 'lone' | 'pair' | 'rider' | 'dancer' | 'crowd'
  palette?: string
}

export interface NamedRef {
  slug: string
  name: string
}

export interface TitleSummary {
  id: string
  slug: string
  title: string
  kind: TitleKind
  year: number
  /** Movies: running time. Series: typical episode length. */
  runtime_min: number
  seasons_count: number | null
  age_rating: string
  /** Average viewer rating, 0–5. */
  rating: number
  rating_count: number
  genres: NamedRef[]
  /** ISO 3166-1 alpha-2 country of origin. */
  country: string
  original_language: string
  audio_languages: string[]
  subtitle_languages: string[]
  /** Subtitles can be auto-translated into more languages on request. */
  auto_translate: boolean
  moods: string[]
  synopsis: string
  quality: Quality
  is_new: boolean
  /** Licence flag: guests may play this title without an account. */
  guest_playback_allowed: boolean
  downloads_allowed: boolean
  clips_allowed: boolean
  artwork: Artwork
}

export interface Credit {
  person: NamedRef
  /** Character name for cast, job for crew. */
  role: string
}

export interface Episode {
  id: string
  number: number
  title: string
  synopsis: string
  runtime_min: number
  /** Set while the episode is scheduled and not out yet: when it opens (D-079). */
  releases_at?: string | null
  /** The episode's still (D-104): a 16:9 WebP (640 wide) and its 320/640/1280 srcset. */
  still?: string | null
  still_srcset?: string | null
}

export interface Season {
  number: number
  year: number
  episodes: Episode[]
}

export interface ReactionPeak {
  /** Position in the film as a fraction 0–1 (spoiler-free: no description of the scene). */
  at: number
  kind: 'gasp' | 'laugh' | 'cry' | 'cheer'
}

export interface TitleDetail extends TitleSummary {
  tagline: string
  cast: Credit[]
  crew: Credit[]
  seasons: Season[]
  /** Reaction intensity across the runtime in equal bins, each 0–1. */
  reaction_heat: number[]
  reaction_peaks: ReactionPeak[]
  /** Public trailer (no entitlement needed); null when the title has none. */
  trailer: Trailer | null
  availability: {
    /** Human-readable territory note, e.g. "Available worldwide". */
    regions: string
    downloads: boolean
    clips: boolean
    drm_required: boolean
  }
}

export interface Review {
  id: string
  author: string
  rating: number
  body: string
  spoiler: boolean
  created_at: string
}

export interface Page<T> {
  items: T[]
  next_cursor: string | null
}

export interface HeroEntry {
  title: TitleSummary
  badge: string
  watching_now: number
}

export interface RankedTitle {
  rank: number
  title: TitleSummary
}

export interface Moment {
  id: string
  title: TitleSummary
  /** Scene position in seconds; the circle opens at this timestamp. */
  at_sec: number
  live_count: number
  /** Live reaction intensity, 0–1. */
  reaction_level: number
}

export interface Collection {
  slug: string
  title: string
  items: TitleSummary[]
}

export interface HomeFeed {
  hero: HeroEntry[]
  top10: { country: string; country_name: string; items: RankedTitle[] }
  moments: Moment[]
  rows: Collection[]
}

export interface Facets {
  genres: NamedRef[]
  countries: { code: string; name: string }[]
  languages: { code: string; name: string }[]
  moods: NamedRef[]
  years: { min: number; max: number }
}

export interface TitleQuery {
  kind?: TitleKind
  genre?: string
  country?: string
  language?: string
  mood?: string
  year_from?: number
  year_to?: number
  min_rating?: number
  max_runtime?: number
  /** Only titles with subtitles in this language. */
  subtitles?: string
  sort?: SortOrder
  cursor?: string
  limit?: number
}

export type SearchHit =
  | { type: 'title'; title: TitleSummary; score: number }
  | { type: 'person'; person: NamedRef; known_for: string[]; score: number }
  | { type: 'genre'; genre: NamedRef; score: number }
  | { type: 'mood'; mood: NamedRef; score: number }

export interface SearchResults {
  query: string
  items: SearchHit[]
  /** True when no exact match was found and results are close (typo-tolerant) matches. */
  close_matches: boolean
}

export interface PopularSearches {
  items: { query: string }[]
}

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string; details?: unknown }
}

/** The fields a poster card renders: what list pages send to the client per title. */
export type CardTitle = Pick<
  TitleSummary,
  'id' | 'slug' | 'title' | 'artwork' | 'is_new' | 'rating'
>

export function toCardTitle(t: CardTitle): CardTitle {
  return {
    id: t.id,
    slug: t.slug,
    title: t.title,
    artwork: t.artwork,
    is_new: t.is_new,
    rating: t.rating,
  }
}

// Playback (spec 7 and 8.7). The API authorizes and returns signed, short-lived manifest URLs;
// video bytes come from the CDN, never through the API.

export type VideoCodec = 'h264' | 'av1'

export interface PlaybackSource {
  codec: VideoCodec
  /** Signed HLS master playlist URL, valid until the session's expires_at. */
  url: string
  /** RFC 6381 codecs string of the ladder's top rung, for capability checks. */
  codecs: string
}

export interface Trailer {
  duration_sec: number
  sources: PlaybackSource[]
}

export interface PlaybackRendition {
  codec: VideoCodec
  height: number
  /** Measured average bitrate (video + audio), bits per second; drives the GB/h estimates. */
  average_bps: number
  /** Declared peak bitrate (HLS BANDWIDTH), bits per second. */
  peak_bps: number
}

/** Priority in the CC menu: official, then human-reviewed auto, then auto. */
export type SubtitleSource = 'official' | 'reviewed' | 'auto'

export interface SubtitleTrack {
  /** The track's id (live API); auto-translated tracks have none. */
  id?: string
  /** BCP 47 language tag. */
  language: string
  label: string
  source: SubtitleSource
  /** WebVTT URL. */
  url: string
}

export interface LanguageOption {
  language: string
  label: string
}

export interface EpisodeRef {
  id: string
  season: number
  number: number
  title: string
}

export interface ThumbnailSprite {
  url: string
  /** Every sheet, in order; each holds columns x rows tiles. Absent: one sheet, `url`. */
  sheets?: string[]
  /** One thumbnail every interval_sec seconds, laid out left to right, top to bottom. */
  interval_sec: number
  columns: number
  rows?: number
  count: number
  width: number
  height: number
}

/** How playback went, since the last batch (D-075): numbered, so a repeat counts once. */
export interface QoeBatch {
  seq: number
  codec?: VideoCodec | null
  /** From asking to play to the first frame. */
  startup_ms?: number | null
  start_height?: number | null
  max_height?: number | null
  played_sec: number
  rebuffer_sec: number
  rebuffer_count: number
  /** Sum of bitrate x seconds played at it. */
  bits: number
  errors: { at: number; code: string; fatal: boolean }[]
}

export interface PlaybackHeartbeat {
  token: string
  expires_at: string
  heartbeat_sec: number
  /** False once a long pause gave the screen back (D-076): play claims one again first. */
  holds_screen: boolean
}

export interface PlaybackSession {
  /** Identifies this stream for heartbeats and the account's stream limit. */
  session_id: string
  /** Presented with every heartbeat; only this player holds it. */
  session_key: string
  heartbeat_sec: number
  /** The media-edge path token in every media URL (/m/{token}/…); heartbeats renew it. */
  token: string
  title_id: string
  slug: string
  title: string
  kind: TitleKind
  episode: EpisodeRef | null
  next_episode: EpisodeRef | null
  duration_sec: number
  /** When the signed URLs stop working; the player re-authorizes after this. */
  expires_at: string
  sources: PlaybackSource[]
  renditions: PlaybackRendition[]
  markers: {
    intro: [number, number] | null
    recap: [number, number] | null
    credits_start: number | null
  }
  thumbnails: ThumbnailSprite | null
  /** A frame of the film, shown at once while the first segments load. */
  poster_url: string | null
  subtitles: SubtitleTrack[]
  /** Languages that can be machine-translated on request (spec 7.4). */
  translatable_languages: LanguageOption[]
  audio_tracks: LanguageOption[]
  /** Where this profile stopped, from the server (any device); null to start at 0. */
  resume_position_sec: number | null
  preferences: {
    /** The profile's subtitle language: a tag, "off", or null when never chosen. */
    subtitle_language: string | null
  }
  /** The highest rung this account may play (D-110): 720 free, 1080 Premium. */
  max_height: number
  premium: boolean
  /** A house pre-roll to show before the film (D-111), or null. */
  ad: HouseAd | null
  /** A code to draw faintly over the picture (D-122), as XXXX-XXXX; null for most titles. */
  watermark?: string | null
}

export interface SubtitleTranslation {
  status: 'preparing' | 'ready'
  track: SubtitleTrack | null
  /** While preparing: when to ask again. */
  retry_after_sec: number | null
}

// Accounts, profiles and the viewer's library (spec 8.1, 8.2). Sessions are httpOnly cookies in
// the real API, so the client never holds a token; it asks GET /auth/session who it is.

export type DataModeSetting = 'auto' | 'saver' | 'standard' | 'high' | 'best'

/** Original avatar colours from the palette (no purple). */
export const AVATARS = ['ember', 'gold', 'ivory', 'sea', 'leaf', 'night'] as const
export type AvatarKey = (typeof AVATARS)[number]

export interface User {
  id: string
  email: string
  display_name: string
  email_verified: boolean
  providers: ('password' | 'google')[]
  created_at: string
}

export interface ProfilePreferences {
  genres: string[]
  /** ISO 3166-1 alpha-2 */
  countries: string[]
  /** BCP 47 */
  languages: string[]
}

export interface Profile {
  id: string
  name: string
  avatar: AvatarKey
  kids: boolean
  /** Highest age rating this profile may watch (e.g. 10 for "10+"); null = no limit. */
  max_age: number | null
  data_mode: DataModeSetting
  preferences: ProfilePreferences
  /** Finished the genre / region / language picker. */
  onboarded: boolean
  /** Movie Circles on this profile: off by default for kids profiles (D-077). */
  circles: boolean
}

export interface SessionInfo {
  user: User | null
  /** The profile chosen on "Who's watching?"; null until one is picked. */
  profile: Profile | null
  profiles_count: number
}

export interface WatchlistItem {
  id: string
  added_at: string
}

export interface EpisodeProgressRecord {
  position_sec: number
  duration_sec: number
  finished: boolean
}

/** A title's watch progress (spec 11 watch_progress), as the device store keeps it too. */
export interface ProgressRecord {
  title_id: string
  slug: string
  kind: TitleKind
  episode: EpisodeRef | null
  next_episode: EpisodeRef | null
  position_sec: number
  duration_sec: number
  finished: boolean
  updated_at: string
  episodes: Record<string, EpisodeProgressRecord>
}

/** The current profile's watchlist and progress. */
export interface Library {
  watchlist: WatchlistItem[]
  progress: ProgressRecord[]
}

// Account settings (spec 8.15, 10): kept on the account, the same on every device.

export const NOTIFICATION_CATEGORIES = [
  'party_invites',
  'party_reminders',
  'new_episodes',
  'replies_mentions',
  'requests',
  'studio',
  'groups',
  'weekly_picks',
] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]
export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'email'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]

export type CircleMode = 'private' | 'anonymous' | 'public'
export type WhoCanInvite = 'everyone' | 'following' | 'nobody'
export type HistoryVisibility = 'only_me' | 'following'

export interface AccountSettings {
  notifications: Record<NotificationCategory, Record<NotificationChannel, boolean>>
  /** No push or email in these hours, in the user's time zone (in-app still collects). */
  quiet_hours: { enabled: boolean; start: string; end: string; timezone: string }
  privacy: {
    circle_mode: CircleMode
    who_can_invite: WhoCanInvite
    /** With "following": invites from anyone else arrive as Party requests (D-083), unless off. */
    party_requests: boolean
    history_visibility: HistoryVisibility
  }
}

export interface DeviceSession {
  id: string
  label: string
  created_at: string
  current: boolean
}

export interface AccountExport {
  exported_at: string
  user: User
  profiles: Profile[]
  libraries: Record<string, Library>
  settings: AccountSettings
  /** Every table's rows about the person, by table name (D-134). */
  records: Record<string, Record<string, unknown>[]>
  /** Columns left out of `records` (credentials, private storage keys), and what they are. */
  withheld: Record<string, string>
  /** Watch parties, notifications, groups and posts, when there are any. */
  [section: string]: unknown
}

// Social (spec 8.9, 8.10, 8.14). People are shown by display name and avatar only; emails and
// account ids of other people never reach the client.

export interface Person {
  id: string
  name: string
  avatar: AvatarKey
  /** The viewer follows this person. */
  following: boolean
}

export type PartyStatus = 'scheduled' | 'live' | 'ended' | 'cancelled'
/** The viewer's relation to a party. */
export type PartyRole = 'host' | 'member' | 'invited' | 'pending'

export interface PartyPlayback {
  position_sec: number
  playing: boolean
  /** Server time the position was taken at (ISO). */
  updated_at: string
}

export interface PartyRecap {
  attendees: Person[]
  top_reactions: { emoji: string; count: number }[]
  highlights: { author: Person; text: string }[]
  peak_moment_sec: number
}

export interface Party {
  id: string
  title: CardTitle & { runtime_min: number; kind: TitleKind; age_rating: string }
  host: Person
  role: PartyRole
  status: PartyStatus
  starts_at: string
  ends_at: string
  members: Person[]
  invited: Person[]
  /** Code joins waiting for the host's approval (host only). */
  requests: Person[]
  /** Muted members: all of them for the host, only the viewer for everyone else. */
  muted: string[]
  locked: boolean
  approve_code_joins: boolean
  shared_control: boolean
  /** Host only: the current code and when it stops working. */
  code: string | null
  code_expires_at: string | null
  playback: PartyPlayback
  server_time: string
  /** Whether this viewer's profile may watch the title (age, territory). */
  eligible: boolean
  ineligible_reason: string | null
  reminder: boolean
  recap: PartyRecap | null
  /** The episode a series party watches (null for films). */
  episode_id: string | null
  /** People the party holds, host included. */
  max_members: number
  /** This viewer's id among the members (the host's id when hosting). */
  me: string
  /** Invited by someone this viewer doesn't follow: shown under Party requests (D-083). */
  request: boolean
  /** Whether this viewer may join the call, and how many cameras the room allows. */
  call: CallInfo
}

/** The party's voice/video call for this viewer (D-081). Kids profiles get none. */
export interface CallInfo {
  available: boolean
  /** Why not: KIDS_PROFILE, CALLS_OFF, or null. */
  reason: string | null
  video_slots: number
}

/** A short-lived ticket into the party's call room (POST /parties/{id}/call/token). */
export interface CallToken {
  url: string
  token: string
  room: string
  identity: string
  /** Whether this person holds a camera slot (the token then lets them publish a camera). */
  can_video: boolean
  expires_at: string
}

export interface PartyMessage {
  id: string
  party_id: string
  kind: 'chat' | 'system'
  author: Person | null
  text: string
  reply_to: { id: string; author: string; text: string } | null
  created_at: string
  /** The viewer wrote it (they can delete it). */
  mine?: boolean
}

export type NotificationKind =
  | 'party_invite'
  | 'party_request'
  | 'party_reminder'
  | 'party_live'
  | 'party_cancelled'
  | 'new_episode'
  | 'mention'
  | 'reply'
  /** A film the viewer asked for is now watchable for them (D-092). */
  | 'request_arrived'
  /** The Studio's answer to a "Submit your film" application (D-101). */
  | 'producer_approved'
  | 'producer_declined'
  /** New posts in a group, grouped: "5 new posts in Lagos Movie Club" (D-146). */
  | 'group_posts'

export interface AppNotification {
  id: string
  kind: NotificationKind
  title: string
  body: string
  href: string
  created_at: string
  read: boolean
  /** Party invites carry Accept / Decline while the invite is open. */
  party_id: string | null
  actionable: boolean
  /** How many events this notice stands for (grouped notices). */
  count: number
}

// Web push and email (Increment 12, D-142 to D-146).

export interface PushConfig {
  enabled: boolean
  /** The VAPID public key for PushManager.subscribe. */
  public_key: string | null
}

export interface PushSubscriptionInfo {
  id: string
  label: string
  data_saver_ok: boolean
  created_at: string
  last_sent_at: string | null
  this_browser: boolean
}

/** The email preference centre, opened from an email's footer with its signed link. */
export interface EmailPrefs {
  scope: string
  /** Masked: a•••@example.com */
  address: string
  email: Record<string, boolean>
}

export interface EmailStatus {
  address: string
  state: 'delivering' | 'suppressed'
  reason: string | null
  can_resume: boolean
}

/** Today's email against Brevo's daily cap (Studio, admins). */
export interface EmailQueueStatus {
  day: string
  sent: number
  cap: number
  percent: number
  level: 'ok' | 'near' | 'party_only' | 'security_only'
  warn_percent: number
  bulk_left: number
  party_left: number
  resets_at: string
  held: number
  digest_people: number
  digest_items: number
  suppressed_today: number
}

/** Realtime messages (spec 14): `{type, channel, ...}`, under 1 KB. */
export type RealtimeMessage = (
  | { type: 'sync'; channel: string; playback: PartyPlayback; by: string; server_time?: string }
  /** A chat message was taken down (host, its author, or reports). */
  | { type: 'chat_removed'; channel: string; message_id: string }
  /** Something about the party changed (members, host, settings): fetch it again. */
  | { type: 'party'; channel: string; reason: string; target?: string | null }
  | { type: 'chat'; channel: string; message: PartyMessage }
  | { type: 'reaction'; channel: string; emoji: string; by: string; at_sec?: number }
  | { type: 'typing'; channel: string; by: string; name: string }
  /** Parties name who is online; circles count who is watching. */
  | { type: 'presence'; channel: string; online?: string[]; viewers?: number }
  | { type: 'comment'; channel: string; comment: CircleComment }
  | { type: 'removed'; channel: string; comment_id: string }
  /** Reactions in a circle over the last couple of seconds (not sent in Data Saver). */
  | { type: 'reactions'; channel: string; counts: Record<string, number> }
  /** Too much was missed to backfill: load the window again. */
  | { type: 'resync'; channel: string }
  | { type: 'error'; channel: string; code: string }
  | { type: 'post'; channel: string; post: GroupPost }
  /** Group channels: something changed that each reader sees their own way (a card, poll,
   * debate, vote or reply, or a muted person posted): load the posts again. */
  | { type: 'changed'; channel: string }
  | { type: 'post_removed'; channel: string; post_id: string }
  | { type: 'subscribed'; channel: string }
) & {
  /** The event's place in the channel, for backfill after a reconnect. */
  id?: string
}

export type CircleReportReason = 'spoiler' | 'abuse' | 'spam' | 'other'

/** Someone the viewer blocked: their comments are never shown to the viewer. */
export interface BlockedPerson {
  id: string
  /** The name on the comment they were blocked from, or "Anonymous viewer". */
  name: string
  blocked_at: string
}

/** The polling fallback's answer (GET /circles/{title}/events). */
export interface RealtimeEvents {
  events: { id: string; event: RealtimeMessage }[]
  last_event_id: string
  gap: boolean
  viewers: number
}

// Movie Circles (spec 8.8): comments stamped with movie time, shown only once the viewer reaches
// that moment.
export type CircleThread = 'scene' | 'after_credits'

export interface CircleComment {
  id: string
  title_id: string
  episode_id: string | null
  thread: CircleThread
  movie_time_sec: number
  /** null for anonymous comments. */
  author: Pick<Person, 'id' | 'name' | 'avatar'> | null
  /** How this comment was posted: private notes are only returned to their author. */
  visibility: CircleMode
  mine: boolean
  text: string
  spoiler: boolean
  likes: number
  liked: boolean
  /** One of the most-liked comments in a busy scene. */
  top: boolean
  created_at: string
}

export interface CircleWindow {
  items: CircleComment[]
  /** Comments after `to` that stay hidden until the viewer gets there. */
  hidden_after: number
  viewers: number
  reactions: { emoji: string; count: number }[]
  /** The viewer has finished the film: "Show all" and "After the credits" are open. */
  finished: boolean
  /** The newest event in the circle's channel, where live updates take over. */
  last_event_id: string
}

// Clips (spec 8.12): up to 60 seconds, cut on the server from the title's stream.
export interface Clip {
  id: string
  title: CardTitle
  episode_id: string | null
  start_sec: number
  end_sec: number
  caption: string
  /** Display name of whoever made it. */
  by: string
  mine: boolean
  created_at: string
  /** The clip's public page: the deep link a share carries. */
  share_path: string
  /** Signed, short-lived stream for the excerpt (the server serves only this range). */
  sources: PlaybackSource[]
}

// Community (spec 8.10).
export type GroupRole = 'owner' | 'admin' | 'member'
export type GroupVisibility = 'public' | 'private'

export interface Group {
  id: string
  name: string
  description: string
  visibility: GroupVisibility
  /** null: not a member (public groups can be read and joined). */
  role: GroupRole | null
  members_count: number
  members_preview: Pick<Person, 'id' | 'name' | 'avatar'>[]
  /** Cover artwork comes from a title the group loves. */
  cover: CardTitle
  /** Owners and admins of a private group get its invite link. */
  invite_path: string | null
  created_at: string
}

export interface GroupMember {
  id: string
  name: string
  avatar: Person['avatar']
  role: GroupRole
  you: boolean
}

export interface PollOption {
  id: string
  label: string
  votes: number
}

export interface Poll {
  question: string
  options: PollOption[]
  my_vote: string | null
  total: number
}

export type DebateSide = 'agree' | 'disagree'

export interface Debate {
  take: string
  agree: number
  disagree: number
  my_side: DebateSide | null
  replies: { agree: number; disagree: number }
}

export interface DebateReply {
  id: string
  side: DebateSide
  author: Pick<Person, 'id' | 'name' | 'avatar'>
  text: string
  created_at: string
}

export type GroupPost = {
  id: string
  group_id: string
  author: Pick<Person, 'id' | 'name' | 'avatar'>
  mine: boolean
  created_at: string
  spoiler: boolean
} & (
  | { kind: 'message'; text: string }
  | { kind: 'title'; text: string; title: CardTitle & { year: number; runtime_min: number } }
  | {
      kind: 'clip'
      text: string
      clip: Pick<Clip, 'id' | 'title' | 'start_sec' | 'end_sec' | 'caption' | 'share_path'>
    }
  | { kind: 'poll'; text: string; poll: Poll }
  | { kind: 'debate'; text: string; debate: Debate }
)

export interface GroupWatchItem {
  title: CardTitle
  added_by: string
  added_at: string
}

export type ReportReason = 'spoiler' | 'harassment' | 'hate' | 'spam' | 'other'

export interface MyReview {
  rating: number | null
  review: Review | null
}

// Glow (spec 8.11): the companion recommends only catalogue titles this profile may watch.
export interface GlowRequest {
  text?: string
  mood?: string
  constraints?: {
    max_minutes?: number | null
    language?: string | null
    group_size?: number | null
  }
}

export interface GlowIntent {
  kind: 'mood' | 'remembered' | 'group' | 'request' | 'unclear'
  moods: string[]
  genres: string[]
  countries: string[]
  language: string | null
  max_minutes: number | null
  group_size: number | null
  family: boolean
  /** How Glow answered: Nigerian English or Pidgin, matching the person (D-087). */
  style: 'en' | 'pcm'
}

export interface GlowPick {
  title: TitleSummary
  why: string
}

export interface GlowReply {
  reply: string
  intent: GlowIntent
  picks: GlowPick[]
  /** model: the language model chose, checked against the catalogue; catalogue: the rules and
   * catalogue search answered (no model, or it was slow or down); refused: off topic, or an
   * attempt to change Glow's rules. */
  source: 'model' | 'catalogue' | 'refused'
  /** An account on a profile that isn't kids: may start a watch party from a pick. */
  can_start_party: boolean
}

// Offline downloads (spec 8.13): a download licence for one rendition of one title or episode.
export interface DownloadOption {
  height: number
  label: string
  /** Estimated size of the whole title at this quality. */
  size_bytes: number
}

export interface DownloadLicence {
  id: string
  title: CardTitle & { kind: TitleKind; runtime_min: number; age_rating: string }
  episode: EpisodeRef | null
  next_episode: EpisodeRef | null
  height: number
  size_estimate_bytes: number
  created_at: string
  expires_at: string
  /** The rendition's media playlists, signed; the client stores every file they list. */
  playlists: {
    video: string
    audio: string
    video_codecs: string
    resolution: string
    bandwidth: number
  }
  session: PlaybackSession
}

// Studio (spec 8.16): admin and creator dashboard.
export type StudioRole = 'admin' | 'editor' | 'moderator' | 'creator'
export type TitleStatus = 'draft' | 'in_review' | 'scheduled' | 'published'

/** How a title may be shown (D-088): licensed directly from its producer or rights owner,
 * non-exclusively or exclusively. Publishing needs the type, its source and proof. */
export type LicenceType = 'direct_non_exclusive' | 'direct_exclusive'

/** An age rating for one territory; titles without one use their own rating. */
export interface TerritoryAgeRating {
  territory: string
  label: string
  min_age: number
}

export interface TitleRights {
  licence_type: LicenceType | null
  licence_source: string
  licence_proof_url: string
  owner: string
  /** ISO-8601 UTC; the title is shown only from starts_at until ends_at. */
  starts_at: string
  ends_at: string
  territory_mode: 'allow' | 'deny'
  territories: string[]
  tier: 'free'
  /** Needs DRM: never offered as a PWA download (D-019). */
  drm_required: boolean
  downloads: boolean
  clips: boolean
  live_commentary: boolean
  guest_playback: boolean
  translation: boolean
  age_ratings: TerritoryAgeRating[]
}

export interface ExpiringLicence {
  title_id: string
  title: string
  status: TitleStatus
  ends_at: string
  days_left: number
}

export type EpisodeStatus = 'draft' | 'scheduled' | 'published'

export interface StudioMarkers {
  intro: [number, number] | null
  recap: [number, number] | null
  credits_start: number | null
}

export interface StudioEpisode {
  id: string
  number: number
  title: string
  runtime_min: number
  /** Its own Skip intro / recap and credits (D-079); a new episode starts with none. */
  markers?: StudioMarkers
  /** Release (D-079): drafts are hidden; a scheduled episode opens at publish_at. New
   * episodes start as drafts. Read-only here: set with releaseEpisode. */
  status?: EpisodeStatus
  publish_at?: string | null
  /** The episode's own cut. */
  video?: 'none' | 'processing' | 'failed' | 'ready'
  /** Its latest upload's processing job. */
  job_id?: string | null
  duration_sec?: number | null
  /** What viewers read beside the episode (D-104). Left out of an edit, it is kept. */
  synopsis?: string
  /** Its still, read-only here: set with studioApi.setStill. */
  still?: EpisodeStill
}

/** An episode's still (D-104): the current picture, and the newest request's state. */
export interface EpisodeStill {
  status: 'none' | 'processing' | 'ready' | 'failed'
  source: 'frame' | 'upload' | null
  src: string | null
  srcset: string | null
  error: string
}

export interface StudioTitle {
  id: string
  slug: string
  title: string
  kind: TitleKind
  status: TitleStatus
  publish_at: string | null
  year: number
  runtime_min: number
  age_rating: string
  tagline: string
  synopsis: string
  genres: string[]
  country: string
  original_language: string
  audio_languages: string[]
  subtitle_languages: string[]
  markers: StudioMarkers
  seasons: { number: number; episodes: StudioEpisode[] }[]
  cast: { name: string; role: string }[]
  crew: { name: string; role: string }[]
  rights: TitleRights
  artwork: Artwork
  job_id: string | null
  created_by: string
  /** Set for creator submissions. */
  submitted_by: string | null
  review_note: string | null
  updated_at: string
  /** What stops publishing right now, in words. */
  publish_blockers: string[]
  /** The online licence (D-102): accepted for the current text, an older one, or none. */
  agreement: 'none' | 'current' | 'outdated'
}

export type JobStage =
  | 'uploading'
  | 'probe'
  /** Uploaded and checked, queued for the encoder (D-070). */
  | 'waiting'
  /** Posters, audio and the H.264 ladder; the title can publish once it is done (D-071). */
  | 'h264'
  /** The AV1 ladder, on the low-priority queue, while the title plays on H.264. */
  | 'av1'
  | 'ready'
  | 'failed'

export interface LadderRung {
  codec: 'h264' | 'av1'
  height: number
  width?: number | null
  crf: number
  maxrate_kbps: number
}

/** One thing the encoder makes, with its own progress (D-071). */
export interface RenditionProgress {
  name: string
  stage: 'h264' | 'av1'
  kind: 'posters' | 'audio' | 'video'
  codec: string
  status: 'pending' | 'running' | 'done' | 'failed'
  /** 0–1. */
  progress: number
  width: number | null
  height: number | null
  language: string | null
  label: string | null
  bytes: number | null
  avg_kbps: number | null
  peak_kbps: number | null
  encode_seconds: number | null
  error: string | null
}

export interface ProcessingJob {
  id: string
  title_id: string
  /** The episode this cut belongs to, for a series (D-079). */
  episode?: { id: string; season: number; number: number; title: string } | null
  file: {
    name: string
    size: number
    type: string
    duration_sec: number
    width: number
    height: number
    sha256: string
  }
  stage: JobStage
  /** 0–1 over the whole job, weighted by each rendition's expected encode time. */
  progress: number
  ladder: LadderRung[]
  /** Empty until the encoder plans the job. */
  renditions: RenditionProgress[]
  /** Posters, audio and H.264 up to 720p are live: the title can be published (D-072). */
  published: boolean
  /** Auto subtitles of this cut, made beside the job, never holding up publishing (D-073). */
  subtitles: JobSubtitles[]
  error: string | null
  created_at: string
}

/** Where a subtitle track is in its life (D-073). Drafts are never shown to viewers. */
export type StudioSubtitleStatus = 'queued' | 'running' | 'draft' | 'ready' | 'failed' | 'skipped'

export interface JobSubtitles {
  id: string
  language: string
  label: string
  status: StudioSubtitleStatus
  progress: number
  error: string | null
}

/** One subtitle track of a title's cut: an auto track from speech-to-text, or an upload. */
export interface StudioSubtitleTrack {
  id: string
  origin: 'auto' | 'upload'
  /** The audio track an auto track was transcribed from. */
  audio_order: number | null
  language: string
  label: string
  status: StudioSubtitleStatus
  progress: number
  cue_count: number
  /** Changes with every save: sent back so an edit never overwrites a newer one. */
  version: number
  engine: string | null
  language_probability: number | null
  error: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  updated_at: string
}

export interface StudioSubtitleDetail extends StudioSubtitleTrack {
  cues: SubtitleCue[]
}

export interface StudioSubtitles {
  /** The cut the tracks are timed to: the one the title plays, else the newest encoded. */
  asset_id: string | null
  duration_sec: number | null
  items: StudioSubtitleTrack[]
}

export interface UploadSession {
  id: string
  title_id: string
  episode_id?: string | null
  part_size: number
  /** For each stored part, its ETag and SHA-256 (hex): what a resume needs. */
  parts: { number: number; done: boolean; etag?: string | null; sha256?: string | null }[]
  completed: boolean
  job_id: string | null
  expires_at: string
}

/** The uploader's declaration: they own the film, or hold a licence for it (D-070). */
export type RightsBasis = 'owner' | 'licensed'

export interface StudioCollection {
  id: string
  kind: 'hero' | 'row'
  title: string
  title_ids: string[]
  starts_at: string | null
  ends_at: string | null
}

export interface StudioUser {
  id: string
  email: string
  display_name: string
  roles: StudioRole[]
  created_at: string
}

export interface AuditEntry {
  id: string
  at: string
  actor: string
  action: string
  target: string
}

export interface ModerationReport {
  id: string
  target: { kind: 'post' | 'review' | 'reply' | 'person'; id: string }
  reason: ReportReason
  note: string
  excerpt: string
  status: 'open' | 'removed' | 'dismissed'
  created_at: string
}

/** A circle comment waiting for (or past) a moderator's look (D-077). */
export interface CircleQueueItem {
  id: string
  title_id: string
  title_name: string
  thread: CircleThread
  movie_time_sec: number
  text: string
  spoiler: boolean
  visibility: CircleMode
  status: 'visible' | 'held' | 'hidden'
  author_name: string
  /** Opaque: groups an author's comments without saying who they are. */
  author_ref: string
  reports: { reason: string; count: number }[]
  notes: string[]
  created_at: string
}

/** A reported party chat message in the Studio queue (D-084). Nothing else of the room. */
export interface PartyQueueItem {
  id: string
  party_id: string
  /** The film the party was watching. */
  title_name: string
  text: string
  status: 'visible' | 'held' | 'hidden'
  author_name: string
  author_ref: string
  reports: { reason: string; count: number }[]
  notes: string[]
  created_at: string
}

export interface CircleBan {
  id: string
  name: string
  until: string
  reason: string
}

/** A word or phrase circle comments may not contain (D-077). Built-in and configured
 *  (CIRCLE_BLOCKED_WORDS) entries are fixed; starter and Studio ones can be removed. */
export interface BlockedWord {
  word: string
  kind: 'word' | 'phrase'
  language: string
  source: 'studio' | 'starter' | 'configured' | 'built_in'
  added_by: string | null
  created_at: string | null
}

export interface BlockedWordTest {
  refused: boolean
  code: string | null
  message: string | null
  matches: string[]
}

export interface SubtitleCue {
  start: number
  end: number
  text: string
}

/** The producer dashboard (D-090): plays, views (sessions that reached qualified watch time:
 * 2 minutes, or 10% of a short film), qualified watch time and the most-reacted scenes. */
export interface ProducerDashboard {
  /** 'demo': seeded figures, not real viewing; the page labels them as demo. */
  source: 'live' | 'demo'
  /** 'own': the producer's own titles; 'all': every title (staff). */
  scope: 'own' | 'all'
  days: number
  /** The producer's time zone (Settings): the days and the period follow it (D-091). */
  timezone: string
  since: string
  until: string
  totals: { plays: number; views: number; watch_seconds: number }
  /** Null until payments and payouts exist: "No earnings yet". */
  earnings: { amount_kobo: number; currency: 'NGN' } | null
  daily: { day: string; views: number; watch_seconds: number }[]
  titles: {
    title_id: string
    title: string
    status: string
    plays: number
    views: number
    watch_seconds: number
    /** Share of views that played the stretch from 90% to 95%; null with no views. */
    completion_rate: number | null
    /** Twenty shares of views, one per twentieth of the film: how many played that part. */
    retention: number[]
  }[]
  /** Views by place. Cities with fewer than 5 views are counted in other_city_views. */
  places: {
    countries: { country: string; name: string; views: number }[]
    cities: { city: string; country: string; views: number }[]
    other_city_views: number
  }
  /** The busiest 10-second scenes of the period. */
  scenes: {
    title_id: string
    title: string
    episode_id: string | null
    episode_label: string | null
    start_sec: number
    end_sec: number
    reactions: number
    emoji: string
  }[]
}

export interface StudioOverview {
  titles: number
  published: number
  in_review: number
  processing: number
  open_reports: number
  users: number
  /** Last 7 days, per title: the viewer's own submissions for creators, the top titles for staff. */
  analytics: {
    title_id: string
    title: string
    status: TitleStatus
    plays_7d: number
    avg_completion: number
  }[]
}

// Film requests (D3, D-092).

export type FilmRequestStatus = 'open' | 'linked' | 'arrived' | 'declined'

export interface FilmRequest {
  id: string
  /** 'text': asked for by name; 'title': a catalogue title not available where they are. */
  kind: 'text' | 'title'
  title_text: string
  year: number | null
  note: string
  /** linked: found and on its way (not named until it arrives); arrived: `title` is set. */
  status: FilmRequestStatus
  decline_reason: string
  title: { id: string; slug: string; title: string } | null
  created_at: string
  arrived_at: string | null
  /** Only on create: this account had asked for the film already. */
  already_requested?: boolean
}

export interface DemandTitle {
  id: string
  slug: string
  title: string
  status: string
}

/** Every request for one film, without who made them. */
export interface DemandGroup {
  key: string
  label: string
  kind: 'text' | 'title'
  status: 'open' | 'linked' | 'declined'
  decline_reason: string
  requests: number
  in_period: number
  arrived: number
  first_at: string
  last_at: string
  years: number[]
  countries: { country: string; requests: number }[]
  notes: string[]
  title: DemandTitle | null
  suggestions: DemandTitle[]
}

export interface DemandDashboard {
  days: number | null
  totals: {
    requests: number
    in_period: number
    groups: number
    open: number
    linked: number
    declined: number
    arrived: number
  }
  groups: DemandGroup[]
}

// Producer onboarding (P1, D-101 to D-103) --------------------------------------------------

export type ApplicationStatus = 'pending' | 'approved' | 'declined' | 'withdrawn'
export type ApplicantRole = 'producer' | 'director' | 'distributor' | 'rights_holder'

export interface ProducerApplicationIn {
  legal_name: string
  company: string
  applicant_role: ApplicantRole
  country: string
  phone: string
  website: string
  film_title: string
  film_kind: 'movie' | 'series'
  film_year: number
  film_language: string
  synopsis: string
  screener_url: string
  rights_statement: 'own_all' | 'licensed'
  note: string
  /** The applicant confirms what they wrote is true. */
  confirmed: boolean
}

export interface ProducerApplication extends Omit<ProducerApplicationIn, 'confirmed'> {
  id: string
  status: ApplicationStatus
  created_at: string
  decided_at: string | null
  decline_reason: string
}

export interface MyApplication {
  application: ProducerApplication | null
  is_creator: boolean
  can_apply: boolean
}

export interface QueuedApplication extends ProducerApplication {
  account_email: string
  account_name: string
  /** Earlier applications from the same account. */
  earlier: number
}

export interface ApplicationQueue {
  items: QueuedApplication[]
  pending: number
}

export interface ProducerAgreement {
  version: string
  /** True while the text is the placeholder, to be replaced by the lawyer's version. */
  placeholder: boolean
  notice: string
  heading: string
  body: string
}

export type MusicBasis = 'original' | 'licensed' | 'mixed' | 'none'

export interface MusicTrack {
  title: string
  rights_holder: string
  licence: string
}

export interface LicenceDeclarations {
  licensor: string
  signer_name: string
  signer_capacity: string
  territory_mode: 'worldwide' | 'countries'
  territories: string[]
  term_years: number
  downloads: boolean
  clips: boolean
  guest_playback: boolean
  translation: boolean
  music_basis: MusicBasis
  music_tracks: MusicTrack[]
  cast_consent: boolean
  minors: boolean
  guardian_consent: boolean
}

export interface AcceptanceIn extends LicenceDeclarations {
  agreement_version: string
  /** The revenue terms shown, sent back unchanged (D-105): AGREEMENT_CHANGED if they moved. */
  revenue_share_pct: number
  effective_from: string | null
  music_confirmed: boolean
  authorised: boolean
}

export interface LicenceAcceptance extends LicenceDeclarations {
  id: string
  agreement_version: string
  placeholder: boolean
  /** The exact text accepted, and its SHA-256. */
  text: string
  text_sha256: string
  /** The revenue share agreed, and the day it starts (D-105). */
  revenue_share_pct: number
  revenue_effective_from: string
  accepted_at: string
  ends_at: string
}

/** The revenue share offered for a producer's title (D-105): a percentage of the net revenue
 * attributed to it, from `effective_from` (or the day of acceptance when null or earlier). */
export interface RevenueTerms {
  share_pct: number
  effective_from: string | null
  /** No editor set them: the default share. */
  default: boolean
  /** Editors, while the title is not out. */
  can_edit: boolean
}

export interface RevenueTermsIn {
  share_pct: number
  effective_from: string | null
}

export interface TitleAgreement {
  status: 'none' | 'current' | 'outdated'
  /** Only producers' own titles need the online licence; editors' titles carry their own. */
  required: boolean
  agreement: ProducerAgreement
  acceptance: LicenceAcceptance | null
  terms: RevenueTerms
}

export interface StillFrames {
  items: { index: number; url: string }[]
  expires_at: number
}

export interface StillUpload {
  key: string
  url: string
  headers: Record<string, string>
}

// ---- Monetisation (P2, D-107 to D-113) -------------------------------------------------------

export type PremiumInterval = 'monthly' | 'yearly'
export type CheckoutItem = 'premium_monthly' | 'premium_yearly' | 'ticket' | 'party_tickets'
export type PaymentStatus = 'pending' | 'success' | 'failed' | 'abandoned'
export type RefundState = 'none' | 'pending' | 'partial' | 'full'

export interface PremiumOffer {
  interval: PremiumInterval
  /** VAT included, in kobo. */
  price_kobo: number
  vat_kobo: number
  days: number
}

export interface BillingOffers {
  available: boolean
  currency: 'NGN'
  vat_rate_pct: number
  prices_include_vat: boolean
  premium: PremiumOffer[]
  renewing_channels: string[]
  one_period_channels: string[]
  benefits: string[]
  free_max_height: number
  premium_max_height: number
  grace_days: number
}

export interface CheckoutIn {
  item: CheckoutItem
  renew?: boolean
  title?: string
  party_id?: string
  seats?: number
}

export interface Checkout {
  reference: string
  authorization_url: string
  amount_kobo: number
  vat_kobo: number
  status: PaymentStatus
}

export interface BillingPayment {
  id: string
  reference: string
  purpose: 'premium' | 'premium_renewal' | 'ticket' | 'party_tickets'
  item: string
  status: PaymentStatus
  amount_kobo: number
  vat_kobo: number
  vat_rate_pct: number
  channel: string | null
  title_slug: string | null
  created_at: string
  paid_at: string | null
  refund_state: RefundState
  refunded_kobo: number
}

export interface BillingSubscription {
  status: 'active' | 'non_renewing' | 'past_due' | 'ended'
  interval: PremiumInterval
  renews: boolean
  price_kobo: number
  current_period_end: string
  grace_until: string | null
  cancelled_at: string | null
}

export interface PremiereTicket {
  title: string
  title_slug: string
  source: 'purchase' | 'party'
  starts_at: string
  ends_at: string
}

export interface BillingMe {
  premium: boolean
  ads: boolean
  max_height: number
  downloads: boolean
  subscription: BillingSubscription | null
  tickets: PremiereTicket[]
  payments: BillingPayment[]
}

export interface Premiere {
  starts_at: string
  ends_at: string
  price_kobo: number
  vat_kobo: number
  access_hours: number
  state: 'upcoming' | 'live' | 'over'
}

export interface PremiereIn {
  starts_at: string
  ends_at: string
  price_kobo: number
  access_hours: number
}

export interface PremiereAccess {
  premiere: Premiere | null
  needs_ticket: boolean
  ticket: PremiereTicket | null
  can_buy: boolean
  /** Seats the host bought for this party that are still free (with ?party=). */
  party_seats_left: number | null
  reason: string | null
}

export interface RefundOut {
  id: string
  amount_kobo: number
  status: 'pending' | 'processed' | 'failed'
  reason: string
  end_access: boolean
  created_at: string
  processed_at: string | null
}

export interface StudioPayment extends BillingPayment {
  account: string | null
  email: string | null
  refundable_kobo: number
  refunds: RefundOut[]
}

export interface StudioPayments {
  items: StudioPayment[]
  next_cursor: string | null
  totals: { gross_kobo: number; vat_kobo: number; net_kobo: number; refunded_kobo: number }
}

export type AdPlacement = 'preroll' | 'banner'

export interface HouseAd {
  id: string
  placement: AdPlacement
  sponsor: string
  headline: string
  click_url: string | null
  /** Picture URLs by width. */
  images: Record<string, string>
  seconds: number
  skip_after: number
  /** Signs this showing's impression, click, skip and complete events. */
  token: string
}

export type AdEvent = 'impression' | 'click' | 'skip' | 'complete'

export interface AdTotals {
  impressions: number
  clicks: number
  skips: number
  completes: number
}

export interface AdIn {
  placement: AdPlacement
  name: string
  sponsor: string
  headline: string
  click_url: string | null
  starts_at: string | null
  ends_at: string | null
  weight: number
  seconds: number
  skip_after: number
  territories: string[]
}

export interface StudioAd extends AdIn {
  id: string
  status: 'draft' | 'active' | 'paused'
  image_status: 'none' | 'processing' | 'ready' | 'failed'
  image_error: string
  images: Record<string, string>
  last_30_days: AdTotals
}

export interface AdDay extends AdTotals {
  day: string
}

export interface AdImageUpload {
  key: string
  url: string
  headers: Record<string, string>
}

// ---- Producer payouts (P3, D-114 to D-121) -----------------------------------------------------

export interface PayoutBank {
  name: string
  code: string
}

export interface AccountResolved {
  token: string
  bank_name: string
  last4: string
  account_name: string
}

export type PayoutAccountStatus = 'active' | 'pending' | 'replaced' | 'cancelled'

export interface PayoutAccount {
  id: string
  bank_name: string
  last4: string
  account_name: string
  status: PayoutAccountStatus
  hold_until: string | null
  created_at: string
}

export type PayoutLineStatus =
  'pay' | 'below_minimum' | 'no_account' | 'account_on_hold' | 'nothing_due'

export type PayoutTransferStatus =
  'queued' | 'pending' | 'otp' | 'success' | 'failed' | 'reversed' | 'unknown'

export interface PayoutStatementRow {
  line_id: string
  month: string
  run_status: string
  earnings_kobo: number
  payable_kobo: number
  status: PayoutLineStatus
  transfer_reference: string | null
  transfer_status: PayoutTransferStatus | null
}

export interface PayoutsMe {
  account: PayoutAccount | null
  pending: PayoutAccount | null
  balance_kobo: number
  reserve_held_kobo: number
  next_reserve_release: string | null
  minimum_kobo: number
  withholding_pct: number
  reserve_pct: number
  reserve_days: number
  hold_hours: number
  statements: PayoutStatementRow[]
}

export interface PayoutEarning {
  title_id: string | null
  title_name: string
  kind: 'pool' | 'premiere'
  views: number
  qualified_minutes: number
  excluded_minutes: number
  gross_kobo: number
  fees_kobo: number
  share_bp: number
  share_kobo: number
}

export interface PayoutTransfer {
  id: string
  attempt: number
  reference: string
  amount_kobo: number
  status: PayoutTransferStatus
  failure: string | null
  completed_at: string | null
}

export interface PayoutLine {
  id: string
  producer_id: string | null
  producer_name: string
  producer_email: string
  licensor: string
  earnings_kobo: number
  withholding_kobo: number
  reserve_kobo: number
  released_kobo: number
  carried_kobo: number
  payable_kobo: number
  status: PayoutLineStatus
  bank_name: string | null
  account_last4: string | null
  account_name: string | null
  name_differs: boolean
  earnings: PayoutEarning[]
  transfers: PayoutTransfer[]
}

/** The month's money, as the API worked it out (D-114). */
export interface PayoutFigures {
  month: string
  timezone: string
  subscriptions_kobo: number
  subscription_fees_kobo: number
  ads_kobo: number
  refunds_kobo: number
  carried_in_kobo: number
  pool_kobo: number
  carried_out_kobo: number
  qualified_seconds: number
  excluded_seconds: number
  platform_seconds: number
  flags_added: Record<string, number>
  withholding_pct: number
  reserve_pct: number
  reserve_days: number
  minimum_kobo: number
}

export interface PayoutRun {
  id: string
  month: string
  status: 'draft' | 'approved' | 'discarded'
  digest: string
  figures: PayoutFigures
  prepared_by: string | null
  prepared_at: string
  approved_by: string | null
  approved_at: string | null
  total_payable_kobo: number
  paying: number
}

export interface PayoutRunDetail extends PayoutRun {
  lines: PayoutLine[]
}

export interface AdRevenueIn {
  month: string
  sponsor: string
  amount_ngn: number
  ad_id?: string | null
  note?: string
}

export interface AdRevenue {
  id: string
  month: string
  sponsor: string
  ad_id: string | null
  amount_kobo: number
  vat_kobo: number
  net_kobo: number
  note: string
  created_at: string
}

export type WatchFlagReason =
  'blocked_account' | 'automation' | 'account_hours' | 'repeat_views' | 'shared_network' | 'manual'

export interface WatchFlag {
  session_id: string
  reason: WatchFlagReason
  note: string
  title_id: string
  user_id: string | null
  qualified_at: string | null
  credited_minutes: number
  device: string
  cleared_at: string | null
  clear_note: string | null
}

export interface PayoutBlock {
  user_id: string
  display_name: string
  reason: string
  created_at: string
}

// Producer trust (P4, D-122 to D-127): leak trace, takedowns and the YouTube search.
export type PiracyPlatform = 'youtube' | 'telegram' | 'facebook' | 'tiktok' | 'website'
export type TakedownStatus =
  'new' | 'reviewing' | 'notice_sent' | 'removed' | 'rejected' | 'dismissed'

export interface TraceSession {
  id: string
  device: string
  territory: string
  /** A keyed hash of the network: it matches other sessions from it, but is not an IP. */
  network_hash: string | null
  party_id: string | null
  started_at: string | null
  last_seen_at: string | null
  ended_at: string | null
  played_seconds: number | null
}

export interface TraceAccount {
  id: string
  email: string
  display_name: string
  created_at: string
  suspended_at: string | null
  suspended_reason: string | null
  premiere_blocked: boolean
  watermarked_sessions: number
}

export interface TraceResult {
  code: string
  issued_at: string
  reason: 'premiere' | 'producer'
  title_id: string
  title: string
  episode_id: string | null
  session: TraceSession
  /** Null for a guest session. */
  account: TraceAccount | null
}

export interface TitleProtection {
  title_id: string
  watermark_always: boolean
  updated_at: string | null
}

export interface TakedownCase {
  id: string
  title_id: string
  title: string
  platform: PiracyPlatform
  url: string
  status: TakedownStatus
  source: 'viewer' | 'producer' | 'monitor' | 'staff'
  reports: number
  created_at: string
  updated_at: string
  notice_sent_at: string | null
  removed_at: string | null
  closed_at: string | null
}

export interface TakedownEvent {
  kind: 'opened' | 'reported' | 'status' | 'note' | 'notice'
  status: TakedownStatus | null
  note: string
  actor: string | null
  at: string
}

export interface TakedownDetail extends TakedownCase {
  events: TakedownEvent[]
  can_manage: boolean
}

export interface TakedownPage {
  items: TakedownCase[]
  next_cursor: string | null
  counts: Record<TakedownStatus, number>
}

export interface TakedownNotice {
  platform: PiracyPlatform
  subject: string
  body: string
  where_to_send: string
  review_note: string
}

export interface MonitorHit {
  id: string
  title_id: string
  title: string
  video_id: string
  url: string
  video_title: string
  channel_title: string
  published_at: string | null
  duration_sec: number | null
  reason: string
  status: 'new' | 'dismissed' | 'case_opened'
  case_id: string | null
  found_at: string
}

export interface MonitorStatus {
  enabled: boolean
  searches_per_day: number
  searched_today: number
  last_run_at: string | null
  titles_never_searched: number
}

// Appeals against a leak-trace restriction (D-128)
export type AppealStatus = 'invited' | 'open' | 'upheld' | 'overturned' | 'expired'

export interface AppealView {
  status: AppealStatus
  reason: string
  suspended: boolean
  premieres: boolean
  restricted_at: string
  expires_at: string
  submitted_at: string | null
  decided_at: string | null
}

export interface Appeal {
  id: string
  user_id: string
  email: string
  display_name: string
  status: AppealStatus
  reason: string
  suspended: boolean
  premieres: boolean
  code: string | null
  message: string | null
  restricted_at: string
  submitted_at: string | null
  decided_at: string | null
  decision_note: string | null
  still_suspended: boolean
  still_blocked: boolean
}

export interface AppealPage {
  items: Appeal[]
  next_cursor: string | null
  open: number
}

// ---- Food ordering with Chowdeck (P5, D-129 to D-133) ----------------------------------------

export interface FoodLinkStatus {
  enabled: boolean
  linked: boolean
  linked_at: string | null
  scopes: string[]
}

/** What a discovered tool does, from its name and input schema (the server decides). */
export type FoodRole =
  | 'addresses'
  | 'restaurants'
  | 'menu'
  | 'cart_add'
  | 'cart_view'
  | 'prepare'
  | 'confirm'
  | 'checkout_status'
  | 'order_status'
  | 'order_timeline'
  | 'guarded'
  | 'other'

export interface FoodToolSchema {
  type?: string
  properties?: Record<string, { type?: string; description?: string }>
  required?: string[]
}

export interface FoodTool {
  name: string
  description: string
  role: FoodRole
  input_schema: FoodToolSchema
}

export interface FoodQuote {
  id: string
  /** Integer minor units (kobo for NGN), in `currency`. */
  amount_minor: number
  currency: string
  lines: { name: string; quantity: number; amount_minor: number }[]
  fees: { label: string; amount_minor: number }[]
  eta_min: number | null
  expires_at: string
}

export interface FoodOrder {
  id: string
  amount_minor: number
  currency: string
  payment: 'pending' | 'paid' | 'failed'
  status: string | null
  delivered: boolean
  title_id: string | null
  party_id: string | null
  told_party: boolean
  payment_url: string | null
  timeline: { status: string; at: string }[]
  created_at: string
}

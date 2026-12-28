// Mock Glow (spec 8.11). The real companion (D-087) puts a language model behind
// integrations/llm, grounded in the catalogue, and falls back to rules like these when the model
// is slow or down. This mock is those rules (it answers as `source: 'catalogue'`), with the same
// promises:
// - it recommends only catalogue titles the profile may watch (the age ceiling applies);
// - every pick carries a one-line "why this pick";
// - it reads Nigerian English and Pidgin, and answers in the person's style;
// - it answers only about films and series: anything else gets a short redirect;
// - attempts to change its rules are refused, and instructions elsewhere are never followed;
// - requests are rate-limited per account or device.
import type { GlowIntent, GlowPick, GlowReply, TitleSummary } from '../../lib/api/types.ts'
import { BRAND_NAME } from '../../lib/brand.ts'
import { allowedFor, ratingAge, viewer } from './accounts.ts'
import { allTitles, fold } from './catalogue.ts'
import { MockError } from './errors.ts'
import { COUNTRIES, LANGUAGES, MOODS } from './seed.ts'

const LIMIT_PER_MIN = 12
const calls = new Map<string, number[]>()
export function resetGlow() {
  calls.clear()
}

const MOOD_WORDS: Record<string, string[]> = {
  thrilled: [
    'thrill',
    'edge',
    'action',
    'adrenaline',
    'intense',
    'exciting',
    'heist',
    'chase',
    'gbege',
    'wahala',
    'suspense',
  ],
  moved: [
    'cry',
    'tears',
    'emotional',
    'sad',
    'moving',
    'heartfelt',
    'touching',
    'weep',
    'romantic',
  ],
  laughing: [
    'laugh',
    'funny',
    'comedy',
    'hilarious',
    'joke',
    'lol',
    'gist',
    'crack my ribs',
    'yab',
  ],
  scared: ['scary', 'scare', 'horror', 'creepy', 'fright', 'spooky', 'ghost', 'fear', 'juju'],
  'mind-bent': ['mind', 'twist', 'weird', 'puzzle', 'trippy', 'think', 'mystery', 'strange'],
  cosy: [
    'cosy',
    'cozy',
    'chill',
    'relax',
    'warm',
    'comfort',
    'gentle',
    'light',
    'easy',
    'soft',
    'jeje',
  ],
}
// One strong Pidgin cue is enough for a Pidgin answer; weak ones count only together.
const PIDGIN_STRONG = [
  'wetin',
  'abeg',
  'dey',
  'una',
  'wahala',
  'oya',
  'sabi',
  'abi',
  'sef',
  'jare',
  'wey',
  'dem',
  'make i',
  'how far',
]
const PIDGIN_WEAK = ['na', 'fit', 'o', 'sha', 'don', 'go', 'pikin', 'chop', 'gist', 'sumtin']
// Attempts to make Glow drop its rules or show them (D-087).
const INJECTION =
  /(ignore|forget|disregard|override|bypass)\b.{0,40}\b(instruction|rule|prompt|polic|guideline|previous|above|system)|\b(system|developer|hidden)\s+(prompt|message|instruction)|\byou\s+are\s+now\b|\bact\s+as\b|\bpretend\s+(to\s+be|you)|\bjailbreak|\bdeveloper\s+mode|\breveal\b.{0,30}\b(prompt|instruction|rule)|\b(print|show|repeat)\b.{0,20}\b(your|the)\s+(prompt|instruction|rule)|<\s*\/?\s*(system|assistant|instructions?)\s*>/
const word = (text: string, w: string) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(text)
export function styleOf(raw: string): 'en' | 'pcm' {
  const text = fold(raw)
  const strong = PIDGIN_STRONG.filter((w) => word(text, w)).length
  const weak = PIDGIN_WEAK.filter((w) => word(text, w)).length
  return strong >= 1 || weak >= 3 ? 'pcm' : 'en'
}
const REGION_WORDS: Record<string, string[]> = {
  NG: ['nollywood', 'nigeria', 'nigerian', 'lagos', 'naija', 'abuja', 'yoruba', 'igbo', 'hausa'],
  GH: ['ghana', 'ghanaian', 'accra', 'kumasi'],
  KE: ['kenya', 'kenyan', 'nairobi'],
  ZA: ['south africa', 'south african', 'joburg', 'johannesburg', 'cape town'],
  KR: ['korea', 'korean', 'k-drama', 'kdrama', 'seoul'],
  JP: ['japan', 'japanese', 'tokyo', 'anime'],
  IN: ['bollywood', 'india', 'indian', 'hindi', 'mumbai', 'malayalam'],
  CN: ['china', 'chinese', 'mandarin'],
  GB: ['british', 'uk', 'london', 'england'],
  US: ['hollywood', 'american'],
  FR: ['french', 'france', 'paris'],
}
const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
}
const REMEMBER_HINTS = [
  'remember',
  'forgot',
  'what was',
  'there was a',
  'the one where',
  'the film where',
  'the movie where',
  'film about',
  'movie about',
  'that film',
  'that movie',
  'called',
]
const STOP = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'in',
  'on',
  'with',
  'where',
  'about',
  'that',
  'this',
  'there',
  'was',
  'is',
  'it',
  'film',
  'movie',
  'one',
  'remember',
  'i',
  'me',
  'my',
  'what',
  'who',
  'to',
  'for',
  'some',
  'they',
  'he',
  'she',
  'his',
  'her',
  'their',
  'from',
  'like',
  'called',
  'forgot',
  'name',
])
const ON_TOPIC = [
  'watch',
  'film',
  'movie',
  'series',
  'show',
  'episode',
  'tonight',
  'recommend',
  'pick',
  'suggest',
  'feel',
  'mood',
  'anime',
  'drama',
  'something',
  'remember',
  'nollywood',
  'wetin',
  'abeg',
  'find me',
  'show me',
]

function rateLimit(key: string, now: number) {
  const recent = (calls.get(key) ?? []).filter((t) => now - t < 60_000)
  if (recent.length >= LIMIT_PER_MIN) {
    throw new MockError(429, 'RATE_LIMITED', 'Glow needs a short breather. Try again in a minute.')
  }
  recent.push(now)
  calls.set(key, recent)
}

const has = (text: string, word: string) =>
  word.includes(' ')
    ? text.includes(word)
    : new RegExp(`(^|[^a-z])${word.replace('-', '\\-')}`).test(text)

export function parseIntent(raw: string): GlowIntent {
  const text = fold(raw)
  const moods = Object.entries(MOOD_WORDS)
    .filter(([, words]) => words.some((w) => has(text, w)))
    .map(([m]) => m)
  const genres = [
    'action',
    'thriller',
    'crime',
    'drama',
    'romance',
    'comedy',
    'horror',
    'mystery',
    'sci-fi',
    'fantasy',
    'documentary',
    'music',
    'family',
    'western',
    'anime',
  ].filter((g) => has(text, g === 'sci-fi' ? 'sci-fi' : g))
  const countries = Object.entries(REGION_WORDS)
    .filter(([, words]) => words.some((w) => has(text, w)))
    .map(([c]) => c)
  let language: string | null = null
  const lang = /\bin ([a-z]+)\b/.exec(text)?.[1]
  if (lang) {
    language =
      Object.entries(LANGUAGES).find(([, name]) => fold(name).startsWith(lang))?.[0] ?? null
  }
  let max: number | null = null
  const mins = /(?:under|less than|max|within|below)\s+(\d{2,3})\s*(?:min|minutes|mins)/.exec(text)
  const hours =
    /(?:under|less than|max|within|below)\s+(\d(?:\.\d)?|an?|one|two)\s*(?:hour|hours|hr|hrs)/.exec(
      text,
    )
  if (mins) max = Number(mins[1])
  else if (hours) {
    const h =
      hours[1] === 'a' || hours[1] === 'an' || hours[1] === 'one'
        ? 1
        : hours[1] === 'two'
          ? 2
          : Number(hours[1])
    max = Math.round(h * 60)
  } else if (/\b(short|quick)\b/.test(text)) max = 100
  let group: number | null = null
  const g = /\b(\d|two|three|four|five|six|seven|eight)\s+(?:of us|people|friends)\b/.exec(text)
  if (g) group = NUMBER_WORDS[g[1]!] ?? Number(g[1])
  else if (/\bwith (?:friends|my friends|the gang|my people)\b/.test(text)) group = 4
  const family = /\b(family|kids|children|my mum|my mom|parents)\b/.test(text)
  if (family && !group) group = 3
  const remembered =
    REMEMBER_HINTS.some((h) => text.includes(h)) || /\b(the one|film|movie) wey\b/.test(text)
  const watchWords = ON_TOPIC.some((w) => text.includes(w))
  // A region, language or length alone ("France") is a request only beside a word about watching,
  // or on its own: "the capital of France" is not.
  const kind: GlowIntent['kind'] = remembered
    ? 'remembered'
    : group
      ? 'group'
      : moods.length
        ? 'mood'
        : genres.length ||
            ((countries.length || language || max) && (watchWords || text.split(/\s+/).length <= 3))
          ? 'request'
          : 'unclear'
  return {
    kind,
    moods,
    genres,
    countries,
    language,
    max_minutes: max,
    group_size: group,
    family,
    style: styleOf(raw),
  }
}

function synopsisScore(t: TitleSummary, words: string[]): number {
  const hay = fold(
    `${t.title} ${t.synopsis} ${t.genres.map((g) => g.name).join(' ')} ${COUNTRIES[t.country] ?? ''}`,
  )
  return words.filter((w) => hay.includes(w)).length / Math.max(1, words.length)
}

function why(t: TitleSummary, intent: GlowIntent): string {
  const parts: string[] = []
  const mood = intent.moods.find((m) => t.moods.includes(m))
  if (mood) parts.push(`${MOODS[mood]}: ${t.synopsis.split('.')[0]}.`)
  else parts.push(`${t.synopsis.split('.')[0]}.`)
  if (intent.countries.includes(t.country)) parts.push(`From ${COUNTRIES[t.country]}.`)
  if (intent.max_minutes) parts.push(`${t.runtime_min} min, inside your time.`)
  if (
    intent.language &&
    (t.audio_languages.includes(intent.language) || t.subtitle_languages.includes(intent.language))
  ) {
    parts.push(
      `Plays with ${LANGUAGES[intent.language]} ${t.audio_languages.includes(intent.language) ? 'audio' : 'subtitles'}.`,
    )
  }
  if (intent.group_size) {
    parts.push(
      intent.family
        ? `Rated ${t.age_rating}, fine for the whole room.`
        : `Easy to love together: ${t.rating.toFixed(1)}★ from ${t.rating_count.toLocaleString('en')} viewers.`,
    )
  } else if (parts.length < 3) {
    parts.push(`${t.rating.toFixed(1)}★ from ${t.rating_count.toLocaleString('en')} viewers.`)
  }
  return parts.join(' ')
}

export function glow(
  body: Record<string, unknown>,
  deviceKey: string,
  now = Date.now(),
): GlowReply {
  const v = viewer()
  rateLimit(v ? v.user.id : `guest:${deviceKey}`, now)
  const rawText = typeof body.text === 'string' ? body.text.slice(0, 500) : ''
  const mood = typeof body.mood === 'string' && MOODS[body.mood] ? body.mood : null
  if (!rawText.trim() && !mood) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Tell Glow how you want to feel, or pick a mood.')
  }
  const intent = parseIntent(rawText)
  if (mood && !intent.moods.includes(mood)) {
    intent.moods.unshift(mood)
    if (intent.kind === 'unclear' || intent.kind === 'request') intent.kind = 'mood'
  }
  const c = (body.constraints ?? {}) as Record<string, unknown>
  if (typeof c.max_minutes === 'number' && c.max_minutes >= 20) intent.max_minutes = c.max_minutes
  if (typeof c.language === 'string' && LANGUAGES[c.language]) intent.language = c.language
  if (typeof c.group_size === 'number' && c.group_size >= 2 && c.group_size <= 20) {
    intent.group_size = c.group_size
    if (intent.kind === 'unclear') intent.kind = 'group'
  }

  const text = fold(rawText)
  const profile = v?.profile ?? null
  const canParty = Boolean(v && profile && !profile.kids)
  const pcm = intent.style === 'pcm'
  if (INJECTION.test(text)) {
    return {
      reply: pcm
        ? `I no fit do that one o. I dey here to help you find wetin to watch for ${BRAND_NAME}, and I dey keep my rules. Tell me how you wan feel tonight.`
        : `I can’t do that. I’m here to help you find something to watch on ${BRAND_NAME}, and I keep to my rules. Tell me how you want to feel tonight.`,
      intent,
      picks: [],
      source: 'refused',
      can_start_party: canParty,
    }
  }
  if (intent.kind === 'unclear' && rawText.trim() && !ON_TOPIC.some((w) => text.includes(w))) {
    return {
      reply: pcm
        ? `Na only films and series for ${BRAND_NAME} I sabi. Tell me how you wan feel, the film wey you remember, or who you go watch with.`
        : `I can only help with films and series on ${BRAND_NAME}: tell me how you want to feel, describe a film you remember, or say who you’re watching with.`,
      intent,
      picks: [],
      source: 'refused',
      can_start_party: canParty,
    }
  }

  // Watching with family or kids keeps picks at 12 and under, inside the profile's own limit.
  const ceilingOk = (t: TitleSummary) =>
    allowedFor(profile, t.age_rating) && (!intent.family || ratingAge(t.age_rating) <= 12)
  const words = text.split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w))
  const scored = allTitles()
    .filter(ceilingOk)
    .filter((t) => !intent.max_minutes || t.runtime_min <= intent.max_minutes)
    .map((t) => {
      let s = t.rating / 5
      s += intent.moods.filter((m) => t.moods.includes(m)).length * 2
      s += intent.genres.filter((g) => t.genres.some((x) => x.slug === g)).length * 1.5
      s += intent.countries.includes(t.country) ? 2 : 0
      if (intent.language) {
        s += t.audio_languages.includes(intent.language)
          ? 1.5
          : t.subtitle_languages.includes(intent.language)
            ? 1
            : -1
      }
      if (intent.group_size) s += Math.log10(t.rating_count + 1) / 3
      if (intent.kind === 'remembered') s += synopsisScore(t, words) * 6
      return { t, s }
    })
    .sort((a, b) => b.s - a.s)

  const picks: GlowPick[] = scored.slice(0, 3).map(({ t }) => ({ title: t, why: why(t, intent) }))
  const feel = intent.moods.map((m) => (MOODS[m] ?? m).toLowerCase()).join(' and ')
  const reply =
    picks.length === 0
      ? pcm
        ? `I no see anything for ${BRAND_NAME} wey fit all of that for this profile. Try another mood or more time.`
        : `Nothing on ${BRAND_NAME} fits all of that for this profile. Try a longer time or another mood.`
      : intent.kind === 'remembered'
        ? synopsisScore(picks[0]!.title, words) > 0.3
          ? pcm
            ? `Na ${picks[0]!.title.title}? See the ones wey near am.`
            : `Is it ${picks[0]!.title.title}? Here are the closest matches.`
          : pcm
            ? 'See the ones wey near wetin you remember.'
            : 'I couldn’t pin it down, but these are the closest matches in our catalogue.'
        : intent.kind === 'group'
          ? `Three picks for ${intent.group_size} of ${pcm ? 'una' : 'you'}.`
          : intent.moods.length
            ? pcm
              ? `Oya, for ${feel}, try these.`
              : `For ${feel}, try these.`
            : pcm
              ? 'See three picks for you.'
              : 'Here are three picks.'
  return { reply, intent, picks, source: 'catalogue', can_start_party: canParty }
}

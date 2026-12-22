// Watch-party code format (owner decision, DECISIONS D-029): GLOW-XXXX-XXXX, 8 random characters
// from an alphabet without the look-alikes 0/O and 1/I/L. 31^8 ≈ 8.5 × 10^11 codes.
// This module only checks the *shape* of what a user typed, for instant inline feedback.
// Whether a code is real, unexpired and usable is decided by the server (rate-limited, hashed
// storage, lockout), never here.

export const PARTY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const PARTY_CODE_PREFIX = 'GLOW'
export const PARTY_CODE_LENGTH = 8

const BODY = `[${PARTY_CODE_ALPHABET}]{4}`
const CANONICAL = new RegExp(`^${PARTY_CODE_PREFIX}-${BODY}-${BODY}$`)

export type PartyCodeCheck =
  { ok: true; code: string } | { ok: false; reason: 'empty' | 'length' | 'characters' }

/**
 * Normalises user input: case-insensitive, ignores spaces and dashes, and accepts the code
 * with or without the GLOW prefix. Look-alike characters are rejected rather than guessed.
 */
export function checkPartyCode(input: string): PartyCodeCheck {
  let raw = input.toUpperCase().replace(/[\s-]+/g, '')
  if (!raw) return { ok: false, reason: 'empty' }
  // Always safe to strip: L and O are not in the alphabet, so no code body starts with GLOW.
  if (raw.startsWith(PARTY_CODE_PREFIX)) raw = raw.slice(PARTY_CODE_PREFIX.length)
  if (raw.length !== PARTY_CODE_LENGTH) return { ok: false, reason: 'length' }
  for (const ch of raw) {
    if (!PARTY_CODE_ALPHABET.includes(ch)) return { ok: false, reason: 'characters' }
  }
  return { ok: true, code: formatPartyCode(raw) }
}

export function isCanonicalPartyCode(code: string): boolean {
  return CANONICAL.test(code)
}

export function formatPartyCode(body: string): string {
  return `${PARTY_CODE_PREFIX}-${body.slice(0, 4)}-${body.slice(4, 8)}`
}

/**
 * Uniformly random code using rejection sampling (256 is not a multiple of 31, so a plain
 * modulo would bias early letters). Used for demos and mocks; production codes are issued
 * server-side with the same alphabet.
 */
export function generatePartyCode(random: (bytes: Uint8Array) => void = defaultRandom): string {
  const n = PARTY_CODE_ALPHABET.length
  const limit = 256 - (256 % n)
  let body = ''
  const buf = new Uint8Array(16)
  while (body.length < PARTY_CODE_LENGTH) {
    random(buf)
    for (const b of buf) {
      if (b < limit && body.length < PARTY_CODE_LENGTH) body += PARTY_CODE_ALPHABET[b % n]
    }
  }
  return formatPartyCode(body)
}

function defaultRandom(bytes: Uint8Array) {
  crypto.getRandomValues(bytes)
}

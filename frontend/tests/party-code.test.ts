import { describe, expect, it } from 'vitest'

import {
  PARTY_CODE_ALPHABET,
  checkPartyCode,
  generatePartyCode,
  isCanonicalPartyCode,
} from '@/lib/party/code'

describe('party code alphabet', () => {
  it('has 31 characters and none of the look-alikes 0, O, 1, I, L', () => {
    expect(PARTY_CODE_ALPHABET).toHaveLength(31)
    for (const ch of '0O1IL') expect(PARTY_CODE_ALPHABET).not.toContain(ch)
    expect(new Set(PARTY_CODE_ALPHABET).size).toBe(31)
  })
})

describe('checkPartyCode', () => {
  it('accepts the canonical form', () => {
    expect(checkPartyCode('GLOW-K7QM-4XT9')).toEqual({ ok: true, code: 'GLOW-K7QM-4XT9' })
  })

  it('normalises case, spaces, missing dashes and a missing prefix', () => {
    for (const input of [
      'glow-k7qm-4xt9',
      ' GLOW K7QM 4XT9 ',
      'GLOWK7QM4XT9',
      'k7qm-4xt9',
      'K7QM4XT9',
    ]) {
      expect(checkPartyCode(input)).toEqual({ ok: true, code: 'GLOW-K7QM-4XT9' })
    }
  })

  it('rejects empty input', () => {
    expect(checkPartyCode('  -- ')).toEqual({ ok: false, reason: 'empty' })
  })

  it('rejects the old 4-character format and overlong codes', () => {
    expect(checkPartyCode('GLOW-K7QM')).toEqual({ ok: false, reason: 'length' })
    expect(checkPartyCode('GLOW-K7QM-4XT9-A')).toEqual({ ok: false, reason: 'length' })
  })

  it('rejects look-alike and non-alphabet characters instead of guessing', () => {
    for (const input of [
      'GLOW-K7QM-4XT0',
      'GLOW-K7QM-4XTO',
      'GLOW-K7QM-4XT1',
      'GLOW-K7QM-4XTI',
      'GLOW-K7QM-4XTL',
      'GLOW-K7QM-4XT!',
    ]) {
      expect(checkPartyCode(input)).toEqual({ ok: false, reason: 'characters' })
    }
  })
})

describe('generatePartyCode', () => {
  it('produces canonical codes that pass validation', () => {
    for (let i = 0; i < 200; i++) {
      const code = generatePartyCode()
      expect(isCanonicalPartyCode(code)).toBe(true)
      expect(checkPartyCode(code)).toEqual({ ok: true, code })
    }
  })

  it('discards bytes that would bias the distribution', () => {
    // 248 is the first byte at or above the rejection limit (256 - 256 % 31).
    let call = 0
    const code = generatePartyCode((buf) => {
      buf.fill(call++ === 0 ? 248 : 0)
    })
    expect(code).toBe('GLOW-AAAA-AAAA')
    expect(call).toBe(2)
  })
})

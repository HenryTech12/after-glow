import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'

import { expect, type Page } from '@playwright/test'

// Helpers for the specs against the real API. Email goes API → Celery worker → SMTP → Mailpit,
// whose HTTP API the tests read like an inbox.
export const LIVE = process.env.E2E_LIVE_API
const MAILPIT = process.env.E2E_MAILPIT ?? 'http://localhost:8025'
const BACKEND = process.env.E2E_BACKEND_DIR ?? '../backend'

export const PASSWORD = 'films4ever1'

interface MailSummary {
  ID: string
  Subject: string
}

/** Waits for an email to `to` whose subject matches, and returns the first link in its text. */
export async function linkFromEmail(to: string, subject: RegExp): Promise<string> {
  let found: string | null = null
  await expect(async () => {
    const query = encodeURIComponent(`to:"${to}"`)
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=${query}`)).json()) as {
      messages: MailSummary[]
    }
    const mail = list.messages.find((m) => subject.test(m.Subject))
    expect(mail, `an email to ${to} matching ${subject}`).toBeTruthy()
    const body = (await (await fetch(`${MAILPIT}/api/v1/message/${mail!.ID}`)).json()) as {
      Text: string
    }
    found = /https?:\/\/\S+/.exec(body.Text)?.[0] ?? null
    expect(found).toBeTruthy()
  }).toPass({ timeout: 20_000 })
  // Open on the app under test, whatever origin the email was built with.
  const url = new URL(found!)
  return url.pathname + url.search
}

/** Signs up through the form, opens the emailed link (which makes the account), onboards.
 * Only the sign-up test itself uses this; every other spec sets up with createTestUser. */
export async function signUpLive(page: Page, email: string, name = 'Ada') {
  await page.goto('/signup')
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  const signup = page.waitForResponse((r) => r.url() === `${LIVE}/api/v1/auth/signup`)
  await page.getByRole('button', { name: 'Create account' }).click()
  expect((await signup).status()).toBe(202)
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  // Real email goes through the worker; the preview inbox is a mock-only aid.
  await expect(page.getByRole('region', { name: 'Preview inbox' })).toHaveCount(0)
  await page.goto(await linkFromEmail(email, /verify/i))
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'What do you love watching?' })).toBeVisible()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('button', { name: 'Start watching' }).click()
  await expect(page).not.toHaveURL(/\/onboarding/)
}

export async function signInLive(page: Page, email: string, next = '/home') {
  await page.goto(`/login?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

interface TestUser {
  name?: string
  roles?: string[]
  /** Base32: two-step sign-in is already on with this secret (newTotpSecret). */
  totpSecret?: string
}

/** A verified account with one profile, made by the operator command (refused in production,
 * D-069), so a spec's setup needs neither the sign-up form nor email. */
export function createTestUser(
  email: string,
  { name = 'Ada', roles = [], totpSecret }: TestUser = {},
) {
  const args = ['-m', 'app.cli', 'create-test-user', email, '--password', PASSWORD, '--name', name]
  for (const r of roles) args.push('--role', r)
  if (totpSecret) args.push('--totp-secret', totpSecret)
  const out = execFileSync('.venv/bin/python', args, { cwd: BACKEND, stdio: 'pipe' })
  return (JSON.parse(String(out)) as { user_id: string }).user_id
}

/** A random authenticator secret, as Studio's setup would show it. */
export function newTotpSecret(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  return Array.from(randomBytes(32), (b) => alphabet[b % 32]).join('')
}

/** Signs a staff account with two-step sign-in on into Studio, with an authenticator code. */
export async function signInStudio(page: Page, email: string, secret: string) {
  await signInLive(page, email, '/studio')
  await expect(page.getByRole('heading', { name: 'Confirm it’s you' })).toBeVisible()
  await page.getByLabel('Code').fill(totp(secret))
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeVisible()
}

/** Gives a role with the operator command (RUNBOOK); it signs the account out everywhere. */
export function grantRole(email: string, role: string) {
  execFileSync('.venv/bin/python', ['-m', 'app.cli', 'grant-role', email, role], {
    cwd: BACKEND,
    stdio: 'pipe',
  })
}

function base32(secret: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of secret.replace(/[\s=]/g, '').toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  }
  const bytes = bits.match(/.{8}/g) ?? []
  return Buffer.from(bytes.map((b) => parseInt(b, 2)))
}

/** RFC 6238 (SHA-1, 6 digits, 30 s), as an authenticator app computes it. */
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const mac = createHmac('sha1', base32(secret)).update(counter).digest()
  const offset = mac[mac.length - 1]! & 0xf
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return value.toString().padStart(6, '0')
}

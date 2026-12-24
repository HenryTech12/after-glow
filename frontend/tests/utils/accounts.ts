import { api } from '@/lib/api/client'
import type { SessionInfo } from '@/lib/api/types'
import { outboxFor } from '@/mocks/data/accounts'

/** Makes an account the way people do (D-066): sign up, then open the emailed link, which
 * creates the account and signs this browser in. */
export async function signUpAndVerify(body: {
  email: string
  password: string
  display_name: string
}): Promise<SessionInfo> {
  await api.signup(body)
  const link = outboxFor(body.email).find((m) => m.link.startsWith('/verify'))?.link
  if (!link) throw new Error(`no sign-up link for ${body.email}`)
  return api.verifyEmail(new URL(link, 'http://x').searchParams.get('token') ?? '')
}

// Mixed mode (Phase B, D-065): accounts are on the live API while other areas still answer from
// the mock. The mock then takes "who is asking" from the live session, so its rules (sign-in,
// kids limits, Studio roles) apply to the real account. Set by lib/api/client.ts only.
import type { Profile, SessionInfo, StudioRole, User } from '@/lib/api/types'

let live: { user: User | null; profile: Profile | null; roles: StudioRole[] } | null = null

export function setLiveIdentity(info: SessionInfo | null, roles?: StudioRole[]): void {
  const keep = info?.user && live?.user?.id === info.user.id ? live.roles : []
  live = { user: info?.user ?? null, profile: info?.profile ?? null, roles: roles ?? keep }
}

export function setLiveRoles(roles: StudioRole[]): void {
  if (live) live.roles = roles
}

/** The live identity, or undefined when the mock keeps its own accounts (mock-only mode). */
export function liveViewer(): { user: User; profile: Profile | null } | null | undefined {
  if (!live) return undefined
  return live.user ? { user: live.user, profile: live.profile } : null
}

/** Studio roles from the live API, or undefined in mock-only mode. */
export function liveRoles(): StudioRole[] | undefined {
  return live ? live.roles : undefined
}

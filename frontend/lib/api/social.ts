// Social endpoints (spec 8.9, 8.14): kept apart from lib/api/client.ts so the pages that do not
// use them (Home's first load included) do not carry them.
import { apiGet, apiRequest } from './client'
import type {
  AppNotification,
  CallToken,
  Party,
  PartyMessage,
  PartyPlayback,
  Person,
} from './types'

const enc = encodeURIComponent
const post = <T>(path: string, body: unknown = {}, idempotencyKey?: string) =>
  apiRequest<T>(path, { method: 'POST', body, idempotencyKey })

export type PartyTab = 'invites' | 'live' | 'upcoming' | 'hosting' | 'past'

export interface PartySettingsPatch {
  locked?: boolean
  approve_code_joins?: boolean
  shared_control?: boolean
  starts_at?: string
}

/** Who to invite: people you've watched with, email addresses, and your own household. */
export interface Invitees {
  people?: string[]
  emails?: string[]
  /** The other profiles on your own account (the only way a kids profile joins a party). */
  household?: boolean
}

export const socialApi = {
  people: (signal?: AbortSignal) => apiGet<{ items: Person[] }>('/people', undefined, signal),
  follow: (id: string, on: boolean) =>
    apiRequest<Person>(`/people/${enc(id)}/follow`, { method: on ? 'PUT' : 'DELETE' }),

  parties: (tab: PartyTab, signal?: AbortSignal) =>
    apiGet<{ items: Party[] }>('/parties', { tab }, signal),
  homeParties: (signal?: AbortSignal) =>
    apiGet<{ live: Party[]; invite: Party | null }>('/parties/home', undefined, signal),
  party: (id: string, signal?: AbortSignal) =>
    apiGet<Party>(`/parties/${enc(id)}`, undefined, signal),
  /** People you've been in a party with: the people you can invite by name. */
  partyPeople: (signal?: AbortSignal) =>
    apiGet<{ items: Person[] }>('/parties/people', undefined, signal),
  createParty: (
    body: {
      title_id: string
      episode_id?: string | null
      starts_at: string | null
      group_id?: string
    } & Invitees,
  ) => post<Party>('/parties', body),
  joinWithCode: (code: string, idempotencyKey: string) =>
    post<{ party: Party; status: 'joined' | 'pending' }>('/parties/join', { code }, idempotencyKey),
  updateParty: (id: string, body: PartySettingsPatch) =>
    apiRequest<Party>(`/parties/${enc(id)}`, { method: 'PATCH', body }),
  invite: (id: string, who: Invitees) => post<Party>(`/parties/${enc(id)}/invite`, who),
  accept: (id: string) => post<Party>(`/parties/${enc(id)}/accept`),
  decline: (id: string) => post<void>(`/parties/${enc(id)}/decline`),
  remind: (id: string, on: boolean) =>
    apiRequest<Party>(`/parties/${enc(id)}/reminder`, { method: 'PUT', body: { on } }),
  leave: (id: string) => post<void>(`/parties/${enc(id)}/leave`),
  regenerateCode: (id: string) => post<Party>(`/parties/${enc(id)}/code`),
  transfer: (id: string, memberId: string) =>
    post<Party>(`/parties/${enc(id)}/transfer`, { member_id: memberId }),
  cancel: (id: string) => post<Party>(`/parties/${enc(id)}/cancel`),
  end: (id: string) => post<Party>(`/parties/${enc(id)}/end`),
  watchAgain: (id: string) => post<Party>(`/parties/${enc(id)}/watch-again`),
  removeMember: (id: string, memberId: string) =>
    apiRequest<Party>(`/parties/${enc(id)}/members/${enc(memberId)}`, { method: 'DELETE' }),
  muteMember: (id: string, memberId: string, muted: boolean) =>
    apiRequest<Party>(`/parties/${enc(id)}/members/${enc(memberId)}/mute`, {
      method: 'PUT',
      body: { muted },
    }),
  answerRequest: (id: string, memberId: string, approve: boolean) =>
    post<Party>(`/parties/${enc(id)}/requests/${enc(memberId)}/${approve ? 'approve' : 'decline'}`),
  setPlayback: (id: string, playback: { position_sec: number; playing: boolean }) =>
    apiRequest<PartyPlayback>(`/parties/${enc(id)}/playback`, { method: 'PUT', body: playback }),
  messages: (id: string, signal?: AbortSignal) =>
    apiGet<{ items: PartyMessage[] }>(`/parties/${enc(id)}/messages`, undefined, signal),
  sendMessage: (id: string, text: string, replyTo: string | null) =>
    post<PartyMessage>(`/parties/${enc(id)}/messages`, { text, reply_to: replyTo }),
  react: (id: string, emoji: string) => post<void>(`/parties/${enc(id)}/reactions`, { emoji }),
  deleteMessage: (id: string, messageId: string) =>
    apiRequest<void>(`/parties/${enc(id)}/messages/${enc(messageId)}`, { method: 'DELETE' }),
  reportMessage: (id: string, messageId: string, reason: string) =>
    post<void>(`/parties/${enc(id)}/messages/${enc(messageId)}/report`, { reason }),
  blockAuthor: (id: string, messageId: string) =>
    post<unknown>(`/parties/${enc(id)}/messages/${enc(messageId)}/block-author`),

  // The call (D-081): a ticket into the room, a camera slot, and the host's mute controls.
  callToken: (id: string) => post<CallToken>(`/parties/${enc(id)}/call/token`),
  camera: (id: string, on: boolean) =>
    apiRequest<{ on: boolean }>(`/parties/${enc(id)}/call/camera`, { method: 'PUT', body: { on } }),
  callMute: (id: string, memberId: string) =>
    post<{ muted: number }>(`/parties/${enc(id)}/call/mute`, {
      member_id: memberId,
      track: 'audio',
    }),
  callMuteAll: (id: string) => post<{ muted: number }>(`/parties/${enc(id)}/call/mute-all`),

  notifications: (signal?: AbortSignal) =>
    apiGet<{ items: AppNotification[]; unread: number }>('/notifications', undefined, signal),
  /** The bell's count: every unread notice, cheap to poll. */
  unread: (signal?: AbortSignal) =>
    apiGet<{ unread: number }>('/notifications/unread', undefined, signal),
  markRead: (ids?: string[]) => post<void>('/notifications/read', ids ? { ids } : {}),
}

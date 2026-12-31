// Community endpoints (spec 8.10), loaded only by community pages and the title rating panel.
import { apiGet, apiRequest } from './client'
import type {
  DebateReply,
  DebateSide,
  Group,
  GroupMember,
  GroupPost,
  GroupRole,
  GroupWatchItem,
  MyReview,
  Person,
  RealtimeEvents,
  RealtimeMessage,
  ReportReason,
} from './types'

const enc = encodeURIComponent
const send = <T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) =>
  apiRequest<T>(path, { method, body })

export type NewPost =
  | { kind: 'message'; text: string; spoiler: boolean }
  | { kind: 'title'; text: string; title_id: string; spoiler: boolean }
  | { kind: 'clip'; text: string; clip_id: string; spoiler: boolean }
  | { kind: 'poll'; question: string; options: string[]; spoiler: boolean }
  | { kind: 'debate'; take: string; spoiler: boolean }

type SafetyPerson = Pick<Person, 'id' | 'name' | 'avatar'>

export const communityApi = {
  groups: (scope: 'mine' | 'discover', signal?: AbortSignal) =>
    apiGet<{ items: Group[] }>('/groups', { scope }, signal),
  group: (id: string, signal?: AbortSignal) =>
    apiGet<Group>(`/groups/${enc(id)}`, undefined, signal),
  create: (body: {
    name: string
    description: string
    visibility: 'public' | 'private'
    cover_title_id?: string
  }) => send<Group>('POST', '/groups', body),
  join: (id: string, token: string | null = null) =>
    send<Group>('POST', `/groups/${enc(id)}/join`, { token }),
  leave: (id: string) => send<void>('POST', `/groups/${enc(id)}/leave`, {}),
  regenerateInvite: (id: string) => send<Group>('POST', `/groups/${enc(id)}/invite`, {}),
  members: (id: string, signal?: AbortSignal) =>
    apiGet<{ items: GroupMember[] }>(`/groups/${enc(id)}/members`, undefined, signal),
  setRole: (id: string, member: string, role: GroupRole) =>
    send<{ items: GroupMember[] }>('PUT', `/groups/${enc(id)}/members/${enc(member)}/role`, {
      role,
    }),
  removeMember: (id: string, member: string) =>
    send<{ items: GroupMember[] }>('DELETE', `/groups/${enc(id)}/members/${enc(member)}`),
  posts: (id: string, signal?: AbortSignal) =>
    apiGet<{ items: (GroupPost & { folded?: boolean })[]; last_event_id: string }>(
      `/groups/${enc(id)}/posts`,
      undefined,
      signal,
    ),
  /** The group channel over HTTP, for when sockets do not work. Groups have no viewer count. */
  events: async (id: string, since: string | undefined): Promise<RealtimeEvents> => {
    const r = await apiGet<{
      events: { id: string; event: RealtimeMessage }[]
      last_event_id: string
      gap: boolean
    }>(`/groups/${enc(id)}/events`, since ? { since } : undefined)
    return { ...r, viewers: 0 }
  },
  post: (id: string, body: NewPost) => send<GroupPost>('POST', `/groups/${enc(id)}/posts`, body),
  deletePost: (id: string, post: string) =>
    send<void>('DELETE', `/groups/${enc(id)}/posts/${enc(post)}`),
  vote: (id: string, post: string, option: string) =>
    send<GroupPost>('PUT', `/groups/${enc(id)}/posts/${enc(post)}/vote`, { option }),
  side: (id: string, post: string, side: DebateSide) =>
    send<GroupPost>('PUT', `/groups/${enc(id)}/posts/${enc(post)}/side`, { side }),
  replies: (id: string, post: string, signal?: AbortSignal) =>
    apiGet<{ items: DebateReply[] }>(
      `/groups/${enc(id)}/posts/${enc(post)}/replies`,
      undefined,
      signal,
    ),
  reply: (id: string, post: string, side: DebateSide, text: string) =>
    send<DebateReply>('POST', `/groups/${enc(id)}/posts/${enc(post)}/replies`, { side, text }),
  watchlist: (id: string, signal?: AbortSignal) =>
    apiGet<{ items: GroupWatchItem[] }>(`/groups/${enc(id)}/watchlist`, undefined, signal),
  setWatchlist: (id: string, titleId: string, on: boolean) =>
    send<{ items: GroupWatchItem[] }>(
      on ? 'PUT' : 'DELETE',
      `/groups/${enc(id)}/watchlist/${enc(titleId)}`,
    ),
  safety: (signal?: AbortSignal) =>
    apiGet<{ blocked: SafetyPerson[]; muted: SafetyPerson[] }>('/me/safety', undefined, signal),
  setSafety: (personId: string, kind: 'block' | 'mute', on: boolean) =>
    send<{ blocked: SafetyPerson[]; muted: SafetyPerson[] }>(
      on ? 'PUT' : 'DELETE',
      `/people/${enc(personId)}/${kind}`,
    ),
  report: (
    target: { kind: 'post' | 'review' | 'reply' | 'person'; id: string },
    reason: ReportReason,
    note = '',
  ) => send<{ id: string }>('POST', '/reports', { target, reason, note }),
  myReview: (titleId: string, signal?: AbortSignal) =>
    apiGet<MyReview>(`/titles/${enc(titleId)}/my-review`, undefined, signal),
  rate: (titleId: string, rating: number) =>
    send<MyReview>('PUT', `/titles/${enc(titleId)}/rating`, { rating }),
  review: (titleId: string, body: string, spoiler: boolean) =>
    send<MyReview>('PUT', `/titles/${enc(titleId)}/review`, { body, spoiler }),
  deleteReview: (titleId: string) => send<MyReview>('DELETE', `/titles/${enc(titleId)}/review`),
}

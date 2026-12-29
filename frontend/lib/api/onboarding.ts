// Producer onboarding (P1, D-101 to D-104): the "Submit your film" open call, the online
// licence per title, and episode stills. A still goes from the browser straight to storage
// with a presigned PUT (spec rule 7); the API only signs it and queues the conversion.
import { apiGet, ApiError, apiRequest, isLive, readError, send } from './client'
import type {
  AcceptanceIn,
  ApplicationQueue,
  ApplicationStatus,
  EpisodeStill,
  MyApplication,
  ProducerAgreement,
  ProducerApplication,
  ProducerApplicationIn,
  RevenueTermsIn,
  StillFrames,
  StillUpload,
  TitleAgreement,
} from './types'

const enc = encodeURIComponent
const ep = (title: string, episode: string) =>
  `/studio/titles/${enc(title)}/episodes/${enc(episode)}`

export const onboardingApi = {
  agreement: () => apiGet<ProducerAgreement>('/producer-agreement'),
  mine: () => apiGet<MyApplication>('/producer-applications/me'),
  apply: (body: ProducerApplicationIn) =>
    apiRequest<ProducerApplication>('/producer-applications', { method: 'POST', body }),
  withdraw: (id: string) =>
    apiRequest<void>(`/producer-applications/${enc(id)}/withdraw`, { method: 'POST' }),
  queue: (status: ApplicationStatus = 'pending') =>
    apiGet<ApplicationQueue>('/studio/applications', { status }),
  approve: (id: string) =>
    apiRequest<ProducerApplication>(`/studio/applications/${enc(id)}/approve`, { method: 'POST' }),
  decline: (id: string, reason: string) =>
    apiRequest<ProducerApplication>(`/studio/applications/${enc(id)}/decline`, {
      method: 'POST',
      body: { reason },
    }),
  titleAgreement: (titleId: string) =>
    apiGet<TitleAgreement>(`/studio/titles/${enc(titleId)}/agreement`),
  accept: (titleId: string, body: AcceptanceIn) =>
    apiRequest<TitleAgreement>(`/studio/titles/${enc(titleId)}/agreement`, {
      method: 'POST',
      body,
    }),
  setTerms: (titleId: string, body: RevenueTermsIn) =>
    apiRequest<TitleAgreement>(`/studio/titles/${enc(titleId)}/agreement/terms`, {
      method: 'PUT',
      body,
    }),
  frames: (titleId: string, episodeId: string) =>
    apiGet<StillFrames>(`${ep(titleId, episodeId)}/frames`),
  setStill: (
    titleId: string,
    episodeId: string,
    body: { source: 'frame'; frame: number } | { source: 'upload'; key: string },
  ) => apiRequest<EpisodeStill>(`${ep(titleId, episodeId)}/still`, { method: 'POST', body }),
  removeStill: (titleId: string, episodeId: string) =>
    apiRequest<void>(`${ep(titleId, episodeId)}/still`, { method: 'DELETE' }),
  /** Signs a PUT for the picture, sends it straight to storage, then asks for the still. */
  uploadStill: async (titleId: string, episodeId: string, file: File): Promise<EpisodeStill> => {
    const data = await file.arrayBuffer()
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    const sha256 = btoa(String.fromCharCode(...digest))
    const signed = await apiRequest<StillUpload>(`${ep(titleId, episodeId)}/still/upload`, {
      method: 'POST',
      body: { content_type: file.type, size: file.size, sha256 },
    })
    // To the bucket, not the API; in mock mode the mock bucket answers (as for video parts).
    const target = new URL(
      signed.url,
      typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
    )
    const put = await send(
      new Request(target, { method: 'PUT', body: data, headers: signed.headers }),
      isLive(`${ep(titleId, episodeId)}/still/upload`),
    )
    if (!put.ok) {
      const err = await readError(put)
      throw new ApiError(put.status, err.code, 'The picture could not be uploaded. Try again.')
    }
    return onboardingApi.setStill(titleId, episodeId, { source: 'upload', key: signed.key })
  },
}

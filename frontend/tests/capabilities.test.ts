import { describe, expect, it } from 'vitest'

import { canUseWebGLScene, networkSuggestsSaver } from '@/lib/capabilities'
import { isDevGalleryEnabled } from '@/lib/dev'

const capable = {
  reducedMotion: false,
  dataSaver: false,
  deviceMemory: 8,
  hardwareConcurrency: 8,
  webgl2: true,
}

describe('canUseWebGLScene', () => {
  it('allows a capable device', () => {
    expect(canUseWebGLScene(capable)).toBe(true)
  })

  it.each([
    ['reduced motion', { reducedMotion: true }],
    ['Data Saver', { dataSaver: true }],
    ['no WebGL2', { webgl2: false }],
    ['under 4 GB memory', { deviceMemory: 2 }],
    ['under 4 cores', { hardwareConcurrency: 2 }],
    ['unknown core count', { hardwareConcurrency: undefined }],
  ])('denies with %s', (_, override) => {
    expect(canUseWebGLScene({ ...capable, ...override })).toBe(false)
  })

  it('treats unreported memory as capable when the CPU check passes', () => {
    expect(canUseWebGLScene({ ...capable, deviceMemory: undefined })).toBe(true)
  })

  it('accepts exactly 4 GB and 4 cores', () => {
    expect(canUseWebGLScene({ ...capable, deviceMemory: 4, hardwareConcurrency: 4 })).toBe(true)
  })
})

describe('networkSuggestsSaver', () => {
  it('follows the Data Saver switch and 2G-class links', () => {
    expect(networkSuggestsSaver(undefined)).toBe(false)
    expect(networkSuggestsSaver({ saveData: true })).toBe(true)
    expect(networkSuggestsSaver({ effectiveType: '2g' })).toBe(true)
    expect(networkSuggestsSaver({ effectiveType: 'slow-2g' })).toBe(true)
    expect(networkSuggestsSaver({ effectiveType: '3g' })).toBe(false)
    expect(networkSuggestsSaver({ effectiveType: '4g', saveData: false })).toBe(false)
  })
})

describe('isDevGalleryEnabled', () => {
  it('is on outside production builds', () => {
    expect(isDevGalleryEnabled({ NODE_ENV: 'development' })).toBe(true)
    expect(isDevGalleryEnabled({ NODE_ENV: 'test' })).toBe(true)
  })

  it('is off in production unless explicitly enabled', () => {
    expect(isDevGalleryEnabled({ NODE_ENV: 'production' })).toBe(false)
    expect(isDevGalleryEnabled({ NODE_ENV: 'production', ENABLE_DEV_GALLERY: 'true' })).toBe(false)
    expect(isDevGalleryEnabled({ NODE_ENV: 'production', ENABLE_DEV_GALLERY: '1' })).toBe(true)
  })

  it('is on in preview deployments that set the flag, and never in a production deployment', () => {
    const flag = { NODE_ENV: 'production', ENABLE_DEV_GALLERY: '1' }
    expect(isDevGalleryEnabled({ ...flag, VERCEL_ENV: 'preview' })).toBe(true)
    expect(isDevGalleryEnabled({ NODE_ENV: 'production', VERCEL_ENV: 'preview' })).toBe(false)
    expect(isDevGalleryEnabled({ ...flag, VERCEL_ENV: 'production' })).toBe(false)
    expect(isDevGalleryEnabled({ ...flag, DEPLOY_ENV: 'production' })).toBe(false)
    expect(isDevGalleryEnabled({ ...flag, DEPLOY_ENV: 'staging' })).toBe(false)
    expect(isDevGalleryEnabled({ NODE_ENV: 'development', VERCEL_ENV: 'production' })).toBe(false)
  })
})

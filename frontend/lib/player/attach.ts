import type Hls from 'hls.js'

import type { PlaybackSource } from '@/lib/api/types'

import { hlsWorkerPath } from './hlsWorker'
import { pickSource } from './source'

/** Attaches an HLS stream to a video element: hls.js where supported, native HLS otherwise. */
export async function attachStream(
  video: HTMLVideoElement,
  sources: PlaybackSource[],
  signal: AbortSignal,
  options: { startPosition?: number } = {},
): Promise<Hls | null> {
  const source = await pickSource(sources)
  const { default: HlsClass } = await import('hls.js')
  if (signal.aborted) return null
  if (HlsClass.isSupported()) {
    const hls: Hls = new HlsClass({
      abrEwmaDefaultEstimate: 400_000,
      capLevelToPlayerSize: true,
      startPosition: options.startPosition ?? -1,
      workerPath: hlsWorkerPath(HlsClass.version),
    })
    hls.loadSource(source.url)
    hls.attachMedia(video)
    return hls
  }
  const h264 = sources.find((s) => s.codec === 'h264') ?? source
  if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = h264.url
  return null
}

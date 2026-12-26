// Picks the ladder to play (spec 7.2): H.264 baseline everywhere, AV1 only where the device
// reports smooth, power-efficient decoding, so phones never fall back to slow software decode.
import type { PlaybackSource } from '@/lib/api/types'

interface Probe {
  isTypeSupported: (type: string) => boolean
  decodingInfo?: (config: MediaDecodingConfiguration) => Promise<MediaCapabilitiesDecodingInfo>
}

function defaultProbe(): Probe | null {
  if (typeof window === 'undefined') return null
  const MS =
    (window as Window & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ??
    window.MediaSource
  if (!MS) return null
  return {
    isTypeSupported: (type) => MS.isTypeSupported(type),
    decodingInfo: navigator.mediaCapabilities
      ? (config) => navigator.mediaCapabilities.decodingInfo(config)
      : undefined,
  }
}

export async function decodesSmoothly(source: PlaybackSource, probe: Probe): Promise<boolean> {
  const [video, audio] = source.codecs.split(',')
  if (!video || !probe.isTypeSupported(`video/mp4; codecs="${video}"`)) return false
  if (audio && !probe.isTypeSupported(`audio/mp4; codecs="${audio}"`)) return false
  if (!probe.decodingInfo) return false
  try {
    const info = await probe.decodingInfo({
      type: 'media-source',
      video: {
        contentType: `video/mp4; codecs="${video}"`,
        width: 1920,
        height: 1080,
        bitrate: 2_000_000,
        framerate: 24,
      },
    })
    return info.supported && info.smooth && info.powerEfficient
  } catch {
    return false
  }
}

/** AV1 when it decodes smoothly and efficiently, otherwise H.264. */
export async function pickSource(
  sources: readonly PlaybackSource[],
  probe: Probe | null = defaultProbe(),
): Promise<PlaybackSource> {
  const h264 = sources.find((s) => s.codec === 'h264')
  const av1 = sources.find((s) => s.codec === 'av1')
  const fallback = h264 ?? sources[0]
  if (!fallback) throw new Error('The playback session has no sources.')
  if (av1 && probe && (await decodesSmoothly(av1, probe))) return av1
  return fallback
}

/** The browser can only play HLS itself (old iOS without Media Source): tokens cannot be
 * swapped mid-film there, so its session asks for one that lasts the film (D-075). */
export function nativeHlsOnly(): boolean {
  if (typeof window === 'undefined') return false
  if ('ManagedMediaSource' in window || 'MediaSource' in window) return false
  return document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''
}

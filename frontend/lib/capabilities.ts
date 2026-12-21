/** Inputs to the "may we run a WebGL scene?" decision. Pure so it can be unit tested. */
export interface DeviceCapabilities {
  reducedMotion: boolean
  dataSaver: boolean
  /** navigator.deviceMemory in GB; undefined where the browser does not report it. */
  deviceMemory: number | undefined
  hardwareConcurrency: number | undefined
  webgl2: boolean
}

/**
 * Spec 5.5: R3F only when not reduced-motion, not Data Saver, deviceMemory >= 4,
 * hardwareConcurrency >= 4 and WebGL2 is available. Unknown memory (Safari, Firefox do not
 * report it) counts as capable when the CPU check passes, so capable iPhones are not excluded.
 */
export function canUseWebGLScene(c: DeviceCapabilities): boolean {
  if (c.reducedMotion || c.dataSaver || !c.webgl2) return false
  if (c.deviceMemory !== undefined && c.deviceMemory < 4) return false
  if (c.hardwareConcurrency === undefined || c.hardwareConcurrency < 4) return false
  return true
}

let webgl2Cache: boolean | undefined
export function detectWebGL2(): boolean {
  if (webgl2Cache !== undefined) return webgl2Cache
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    webgl2Cache = gl !== null
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    webgl2Cache = false
  }
  return webgl2Cache
}

interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

/** The browser's own hint that data should be saved (Data Saver switch or a 2G-class link). */
export function networkSuggestsSaver(conn: NetworkInformationLike | undefined): boolean {
  if (!conn) return false
  if (conn.saveData) return true
  return conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g'
}

export function getConnection(): (NetworkInformationLike & EventTarget) | undefined {
  if (typeof navigator === 'undefined') return undefined
  return (navigator as Navigator & { connection?: NetworkInformationLike & EventTarget }).connection
}

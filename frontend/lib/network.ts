// The browser's network hints, apart from the WebGL probes in lib/capabilities so the motion
// policy can read them without bundling those (D-035).

export interface NetworkInformationLike {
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

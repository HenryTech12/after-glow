/** iOS 13+ needs an explicit, user-initiated permission request for motion sensors. */
export async function requestOrientationPermission(): Promise<boolean> {
  const Ctor = (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent as
    { requestPermission?: () => Promise<'granted' | 'denied'> } | undefined
  if (!Ctor) return false
  if (typeof Ctor.requestPermission !== 'function') return true
  try {
    return (await Ctor.requestPermission()) === 'granted'
  } catch {
    return false
  }
}

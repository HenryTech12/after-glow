/**
 * An image that failed before React hydrated never reaches its onError handler. This ref
 * callback catches that case: a finished image with no pixels is broken.
 */
export function brokenImageRef(onBroken: () => void) {
  return (img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth === 0) onBroken()
  }
}

import { SCENE_LAYERS } from './urls.ts'
import { renderSvg } from './render.ts'
import type { ArtDescriptor, Aspect } from './types.ts'

// The whole art kit, drawing included: build scripts, server code and Studio. Client
// components on the watching side import './meta.ts' (no SVG renderer).
export * from './meta.ts'
export { renderSvg } from './render.ts'

export function renderScene(d: ArtDescriptor, aspect: Aspect): string {
  return renderSvg(d, aspect, SCENE_LAYERS)
}

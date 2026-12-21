// Types for the procedural poster generator. Kept free of path aliases and runtime imports so
// the build-time export script can load this folder directly with Node's type stripping.

export type SceneKind = 'hills' | 'city' | 'sea' | 'neon' | 'desert' | 'forest'
export type SubjectKind = 'lone' | 'pair' | 'rider' | 'dancer' | 'crowd'
export type Aspect = 'poster' | 'backdrop'
export type LayerName = 'sky' | 'far' | 'near' | 'subject'

export interface Palette {
  skyTop: string
  skyMid: string
  skyBottom: string
  sun: string
  far: string
  near: string
  subject: string
  /** Rim light, windows, neon lines. */
  glow: string
  /** Title colour, always high-contrast on the art's lower third. */
  text: string
  night: boolean
}

export interface ArtSeed {
  slug: string
  title: string
  kicker?: string
  scene?: SceneKind
  subject?: SubjectKind
  palette?: string
}

export interface TitleTreatment {
  weight: 600 | 800
  uppercase: boolean
  align: 'start' | 'center'
  /** Letter spacing in em. */
  tracking: number
  color: string
  accent: string
}

export interface ArtDescriptor {
  slug: string
  title: string
  kicker?: string
  scene: SceneKind
  subject: SubjectKind
  paletteName: string
  palette: Palette
  treatment: TitleTreatment
}

/** One SVG layer: definitions (gradients) and drawable markup, ids already namespaced. */
export interface SvgPart {
  defs: string
  body: string
}

'use client'

import { Canvas, useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import { AdditiveBlending, BackSide, Color, type Mesh, type ShaderMaterial } from 'three'

import type { OrbState } from '@/components/3d/Orb'

const STOPS = ['#fff3e2', '#f1d7a8', '#d4af75', '#b5523a', '#b51224', '#3a0a10']

const vertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vPos;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = normalize(-mv.xyz);
    vPos = position;
    gl_Position = projectionMatrix * mv;
  }
`

const fragment = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform vec3 uStops[6];
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vPos;

  vec3 ramp(float t) {
    t = clamp(t, 0.0, 1.0) * 5.0;
    int i = int(floor(t));
    float f = fract(t);
    if (i >= 5) return uStops[5];
    return mix(uStops[i], uStops[i + 1], smoothstep(0.0, 1.0, f));
  }

  void main() {
    // Light from the upper left, like the CSS orb's 38% / 34% highlight.
    vec3 light = normalize(vec3(-0.5, 0.55, 0.65));
    float lit = pow(max(dot(normalize(vNormal), light), 0.0), 1.3);
    // Slow inner light drift: a product of waves has no pole, so no pinwheel artefact.
    vec3 p = vPos * 2.6;
    float swirl = sin(p.x + uTime * 0.5) * sin(p.y * 1.3 - uTime * 0.35) * sin(p.z + uTime * 0.27);
    float t = 1.0 - lit * 0.95 + swirl * 0.12 * (0.6 + uEnergy);
    vec3 col = ramp(t);
    float rim = pow(1.0 - max(dot(normalize(vNormal), vView), 0.0), 2.5);
    col += vec3(0.83, 0.69, 0.46) * rim * 0.35;
    gl_FragColor = vec4(col, 1.0);
  }
`

const haloFragment = /* glsl */ `
  uniform float uEnergy;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float f = pow(1.0 - abs(dot(normalize(vNormal), vView)), 3.0);
    vec3 col = mix(vec3(0.71, 0.07, 0.14), vec3(0.83, 0.69, 0.46), f);
    gl_FragColor = vec4(col, f * (0.55 + uEnergy * 0.3));
  }
`

function OrbMesh({ state }: { state: OrbState }) {
  const mesh = useRef<Mesh>(null)
  const material = useRef<ShaderMaterial>(null)
  const halo = useRef<ShaderMaterial>(null)
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uEnergy: { value: 0 },
      uStops: { value: STOPS.map((c) => new Color(c)) },
    }),
    [],
  )
  const haloUniforms = useMemo(() => ({ uEnergy: { value: 0 } }), [])
  const target = state === 'idle' ? 0 : state === 'listening' ? 0.6 : 1

  useFrame((_, delta) => {
    const u = material.current?.uniforms
    if (!u || !mesh.current) return
    const time = (u.uTime!.value as number) + delta
    u.uTime!.value = time
    const energy = (u.uEnergy!.value as number) + (target - (u.uEnergy!.value as number)) * 0.08
    u.uEnergy!.value = energy
    if (halo.current) halo.current.uniforms.uEnergy!.value = energy
    // Breathing scale, quicker while listening or speaking.
    const s = 1 + Math.sin(time * (1.1 + energy * 2.4)) * (0.025 + energy * 0.02)
    mesh.current.scale.setScalar(s)
  })

  return (
    <group>
      <mesh ref={mesh}>
        <sphereGeometry args={[1, 64, 64]} />
        <shaderMaterial
          ref={material}
          vertexShader={vertex}
          fragmentShader={fragment}
          uniforms={uniforms}
        />
      </mesh>
      <mesh scale={1.35}>
        <sphereGeometry args={[1, 48, 48]} />
        <shaderMaterial
          ref={halo}
          vertexShader={vertex}
          fragmentShader={haloFragment}
          uniforms={haloUniforms}
          side={BackSide}
          transparent
          depthWrite={false}
          blending={AdditiveBlending}
        />
      </mesh>
    </group>
  )
}

export interface OrbGLProps {
  size: number
  state: OrbState
  /** Render loop runs only while on screen and the tab is visible. */
  running: boolean
  /** Called once the first frame can render, so the CSS stand-in can step aside. */
  onReady?: () => void
}

/** WebGL shader orb. Loaded lazily, only on capable devices (see LazyOrb). */
export default function OrbGL({ size, state, running, onReady }: OrbGLProps) {
  return (
    <div style={{ width: size * 1.3, height: size * 1.3 }} data-testid="orb-gl">
      <Canvas
        dpr={[1, 1.5]}
        frameloop={running ? 'always' : 'never'}
        camera={{ position: [0, 0, 3.6], fov: 45 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'low-power' }}
        onCreated={() => onReady?.()}
      >
        <OrbMesh state={state} />
      </Canvas>
    </div>
  )
}

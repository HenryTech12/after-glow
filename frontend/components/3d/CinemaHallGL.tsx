'use client'

import { Canvas, useFrame } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  type Group,
  type InstancedMesh,
  type MeshBasicMaterial,
  Object3D,
  type Points,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from 'three'

import { rngFor } from '@/lib/art/meta'

const ROWS = 7
const SEATS = 18

function Seats() {
  const ref = useRef<InstancedMesh>(null)
  const count = ROWS * SEATS
  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh) return
    const o = new Object3D()
    let i = 0
    for (let r = 0; r < ROWS; r += 1) {
      for (let s = 0; s < SEATS; s += 1) {
        const x = (s - (SEATS - 1) / 2) * 0.62 + (r % 2) * 0.31
        o.position.set(x, 0.35 + r * 0.32, -r * 1.05)
        o.rotation.set(-0.12, 0, 0)
        o.updateMatrix()
        mesh.setMatrixAt(i, o.matrix)
        i += 1
      }
    }
    mesh.instanceMatrix.needsUpdate = true
  }, [])
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]}>
      <boxGeometry args={[0.52, 0.7, 0.16]} />
      <meshStandardMaterial color="#9a1424" roughness={0.8} />
    </instancedMesh>
  )
}

const APEX: [number, number, number] = [0, 7.2, 5.5]
const SCREEN_CENTRE: [number, number, number] = [0, 4.2, -13]
const BEAM_LENGTH = Math.hypot(SCREEN_CENTRE[1] - APEX[1], SCREEN_CENTRE[2] - APEX[2])

function Beam() {
  const group = useRef<Group>(null)
  const material = useRef<MeshBasicMaterial>(null)
  useLayoutEffect(() => {
    group.current?.lookAt(...SCREEN_CENTRE)
  }, [])
  useFrame(({ clock }) => {
    if (!material.current) return
    const t = clock.elapsedTime
    material.current.opacity = 0.075 + Math.sin(t * 23) * 0.008 + Math.sin(t * 7.3) * 0.01
  })
  // A cone from the projection booth above and behind the audience to the screen.
  return (
    <group ref={group} position={APEX}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, BEAM_LENGTH / 2]}>
        <coneGeometry args={[5.6, BEAM_LENGTH, 48, 1, true]} />
        <meshBasicMaterial
          ref={material}
          color="#f1d7a8"
          transparent
          opacity={0.08}
          side={DoubleSide}
          depthWrite={false}
          blending={AdditiveBlending}
          fog={false}
        />
      </mesh>
    </group>
  )
}

function Dust() {
  const ref = useRef<Points>(null)
  const geometry = useMemo(() => {
    const rng = rngFor('hall-gl', 'dust')
    const n = 220
    const positions = new Float32Array(n * 3)
    for (let i = 0; i < n; i += 1) {
      // Scattered along the beam, denser near the booth.
      const k = rng() ** 1.4
      positions[i * 3] = (rng() - 0.5) * (0.6 + k * 6)
      positions[i * 3 + 1] =
        APEX[1] + (SCREEN_CENTRE[1] - APEX[1]) * k + (rng() - 0.5) * (0.4 + k * 3)
      positions[i * 3 + 2] = APEX[2] + (SCREEN_CENTRE[2] - APEX[2]) * k
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(positions, 3))
    return g
  }, [])
  useFrame((_, delta) => {
    if (ref.current) ref.current.rotation.z += delta * 0.02
  })
  return (
    <points ref={ref} geometry={geometry}>
      <pointsMaterial
        color="#fff3e2"
        size={0.035}
        transparent
        opacity={0.75}
        depthWrite={false}
        blending={AdditiveBlending}
        fog={false}
      />
    </points>
  )
}

const SCREEN_W = 11
const SCREEN_H = 4.6
const SCREEN_ASPECT = SCREEN_W / SCREEN_H

function Screen({ image }: { image?: string }) {
  const material = useRef<MeshBasicMaterial>(null)
  useEffect(() => {
    if (!image) return
    let texture: Texture | undefined
    let cancelled = false
    new TextureLoader().load(image, (loaded) => {
      if (cancelled) {
        loaded.dispose()
        return
      }
      loaded.colorSpace = SRGBColorSpace
      // Cover-fit the artwork to the screen's aspect ratio instead of stretching it.
      const img = loaded.image as { width: number; height: number }
      const imageAspect = img.width / img.height
      if (imageAspect < SCREEN_ASPECT) {
        loaded.repeat.set(1, imageAspect / SCREEN_ASPECT)
        loaded.offset.set(0, (1 - imageAspect / SCREEN_ASPECT) / 2)
      } else {
        loaded.repeat.set(SCREEN_ASPECT / imageAspect, 1)
        loaded.offset.set((1 - SCREEN_ASPECT / imageAspect) / 2, 0)
      }
      texture = loaded
      if (material.current) {
        material.current.map = loaded
        material.current.needsUpdate = true
      }
    })
    return () => {
      cancelled = true
      texture?.dispose()
    }
  }, [image])
  useFrame(({ clock }) => {
    if (material.current) {
      const flicker = 0.86 + Math.sin(clock.elapsedTime * 17) * 0.03
      material.current.color.setRGB(flicker, flicker * 0.96, flicker * 0.9)
    }
  })
  return (
    <mesh position={[0, 4.2, -13]}>
      <planeGeometry args={[SCREEN_W, SCREEN_H]} />
      <meshBasicMaterial ref={material} color="#d9c8ad" fog={false} />
    </mesh>
  )
}

export interface CinemaHallGLProps {
  running: boolean
  /** Artwork projected on the screen. */
  screenImage?: string
  onReady?: () => void
}

/** WebGL cinema hall. Loaded lazily, only on capable devices (see CinemaHall). */
export default function CinemaHallGL({ running, screenImage, onReady }: CinemaHallGLProps) {
  return (
    <Canvas
      dpr={[1, 1.5]}
      frameloop={running ? 'always' : 'never'}
      camera={{ position: [0, 4.4, 6.5], fov: 55, rotation: [-0.14, 0, 0] }}
      gl={{ antialias: true, alpha: false, powerPreference: 'low-power' }}
      onCreated={({ gl }) => {
        gl.setClearColor('#0b0506')
        onReady?.()
      }}
      data-testid="cinema-hall-gl"
    >
      <fog attach="fog" args={['#0b0506', 8, 26]} />
      <ambientLight intensity={0.6} color="#ffd9c0" />
      <pointLight
        position={[0, 4.5, -11]}
        intensity={2.2}
        color="#f1d7a8"
        decay={0}
        distance={24}
      />
      <spotLight
        position={[0, 7, 7]}
        angle={0.6}
        penumbra={0.9}
        intensity={2.5}
        decay={0}
        color="#d4af75"
      />
      <Screen image={screenImage} />
      <Seats />
      <Beam />
      <Dust />
    </Canvas>
  )
}

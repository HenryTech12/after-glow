'use client'

import { HeroStage, type HeroStageProps } from '@/components/3d/HeroStage'
import { MotionRoot } from '@/components/motion/MotionRoot'

// Loaded by HomeHero after `load` (D-035): the hero with Framer Motion, tilt and parallax.
export function InteractiveHero(props: HeroStageProps) {
  return (
    <MotionRoot>
      <HeroStage {...props} />
    </MotionRoot>
  )
}

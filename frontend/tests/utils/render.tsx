import { render } from '@testing-library/react'
import { LazyMotion, MotionConfig, domMax } from 'framer-motion'
import type { ReactElement } from 'react'

/** Render inside the same motion providers the app uses (features loaded synchronously). */
export function renderWithMotion(ui: ReactElement) {
  return render(
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        {ui}
      </LazyMotion>
    </MotionConfig>,
  )
}

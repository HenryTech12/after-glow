import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'

import { installBrowserMocks } from './tests/utils/browser'

beforeEach(() => {
  installBrowserMocks()
  localStorage.clear()
})
afterEach(() => cleanup())

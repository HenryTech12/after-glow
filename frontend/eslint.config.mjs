import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Copied from hls.js at build time (scripts/copy-hls-worker.mjs); not our code.
    'public/vendor/**',
    'public/sw.js',
    'test-results/**',
    'playwright-report/**',
    '.lighthouseci/**',
  ]),
])

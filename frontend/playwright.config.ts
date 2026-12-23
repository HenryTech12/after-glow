import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT ?? 3100)

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /\.timing\.spec\.ts$/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testIgnore: /\.timing\.spec\.ts$/ },
    // Timing budgets are measured alone: after the other projects, one test at a time, so no
    // other test competes for the CPU. Each timing spec sets up its own devices.
    {
      name: 'timing',
      testMatch: /\.timing\.spec\.ts$/,
      dependencies: ['desktop', 'mobile'],
      fullyParallel: false,
      // No retries: a timing check that passes only on a retry is a failure (D-050).
      retries: 0,
    },
  ],
  // E2E runs against the production build so the service worker is active.
  webServer: {
    command: `pnpm start --port ${PORT}`,
    url: `http://localhost:${PORT}/home`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    // The dev-only component gallery is switched on at runtime for the 3D kit tests.
    env: { ENABLE_DEV_GALLERY: '1' },
  },
})

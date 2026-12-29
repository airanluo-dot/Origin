import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const fallback = existsSync('/usr/bin/chromium') && !process.env.CI ? '/usr/bin/chromium' : undefined
const chromium = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? fallback
const webkit = process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE
const baseURL = 'http://127.0.0.1:4341/Origin/'

export default defineConfig({
  testDir: './e2e',
  webServer: {
    command: 'node scripts/serve.mjs --port 4341',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30000,
  },
  outputDir: 'test-results/browser',
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 950 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  workers: 2,
  timeout: 60000,
  expect: { timeout: 10000 },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: { executablePath: chromium } } },
    { name: 'webkit', use: { browserName: 'webkit', launchOptions: { executablePath: webkit } } },
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
})

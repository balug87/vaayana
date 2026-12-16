import { defineConfig, devices } from '@playwright/test';

// VAAYANA_E2E_PORT picks another port when 4173 is busy (for example a preview from another checkout).
// VAAYANA_BASE_PATH runs the same checks against a build made for that path, such as /vaayana/ for GitHub Pages.
const port = Number(process.env.VAAYANA_E2E_PORT || 4173);
const base = process.env.VAAYANA_BASE_PATH || '/';
const url = `http://127.0.0.1:${port}${base}`;

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: ['**/pages/**'],
  fullyParallel: false,
  use: { baseURL: url, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url,
    // A server already on the port may be another checkout's build, so reuse it only when asked to.
    reuseExistingServer: process.env.VAAYANA_E2E_REUSE === '1',
    timeout: 30000,
  },
});

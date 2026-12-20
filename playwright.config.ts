import { defineConfig, devices } from '@playwright/test';

/**
 * E2E_TARGET=preview のときは、ビルド結果（vite preview）に対して実行する。
 * 開発サーバーだけで動いてビルドで壊れるもの（地図のワーカーなど）を見つけるため。
 */
const preview = process.env['E2E_TARGET'] === 'preview';
const port = preview ? 4173 : 5173;
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL,
    viewport: { width: 1400, height: 900 },
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } },
    },
  ],
  webServer: {
    command: preview
      ? `npm run build && npx vite preview --port ${port} --strictPort`
      : 'npm run dev',
    url: baseURL,
    reuseExistingServer: !preview,
    timeout: 180_000,
  },
});

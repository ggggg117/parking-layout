import { defineConfig, devices } from '@playwright/test';

/**
 * E2E_TARGET=preview のときは、ビルド結果（vite preview）に対して実行する。
 * 開発サーバーだけで動いてビルドで壊れるもの（地図のワーカーなど）を見つけるため。
 * E2E_TARGET=gas のときは、GAS 版の貼り付け用ファイルを、Apps Script を模したサーバー
 * （scripts/gas/mockServer.ts）で開き、tests/e2e/gas.spec.ts だけを実行する。
 */
const target = process.env['E2E_TARGET'];
const preview = target === 'preview';
const gas = target === 'gas';
const port = gas ? 4174 : preview ? 4173 : 5173;
const baseURL = `http://localhost:${port}`;

function serverCommand(): string {
  if (gas) {
    return `npm run build:gas && node --import ./bench/register.mjs scripts/gas/mockServer.ts ${port}`;
  }
  return preview ? `npm run build && npx vite preview --port ${port} --strictPort` : 'npm run dev';
}

export default defineConfig({
  testDir: 'tests/e2e',
  ...(gas ? { testMatch: 'gas.spec.ts' } : { testIgnore: 'gas.spec.ts' }),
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
    command: serverCommand(),
    url: baseURL,
    reuseExistingServer: !preview && !gas,
    timeout: 180_000,
  },
});

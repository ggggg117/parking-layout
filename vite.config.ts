import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 通常（GitHub Pages 版）と、`--mode gas`（Google Apps Script の Web アプリ版。docs/GAS.md）の 2 つ。
 * GAS 版は別のファイルを配信できないので、Worker・フォントを埋め込み、JavaScript を 1 本・CSS を 1 本にする。
 * それを scripts/build_gas.mjs が貼り付け用のファイルに分ける。
 */
export default defineConfig(({ mode }) => {
  const gas = mode === 'gas';
  return {
    // GitHub Pages ではリポジトリ名のパスで配信するので、ワークフローから VITE_BASE で渡す
    base: gas ? './' : (process.env['VITE_BASE'] ?? '/'),
    plugins: [react()],
    worker: { format: 'es' },
    server: { port: 5173, strictPort: true },
    // GAS 版：src/platform の替えるファイルの import を xxx.gas に替える（src/platform/README.md）
    resolve: gas
      ? {
          alias: [
            {
              find: /^(\.{1,2}\/(?:[\w.-]+\/)*platform\/(?:searchWorker|mapWorker|pdfFont))$/,
              replacement: '$1.gas',
            },
          ],
        }
      : {},
    build: gas
      ? {
          outDir: 'dist-gas/vite',
          emptyOutDir: true,
          cssCodeSplit: false,
          assetsInlineLimit: () => true,
          rolldownOptions: { output: { codeSplitting: false } },
          // 1 本にまとめるのは意図どおりなので、大きさの警告は出さない（約 4MB。scripts/gas が圧縮して分ける）
          chunkSizeWarningLimit: 8_000,
        }
      : {},
  };
});

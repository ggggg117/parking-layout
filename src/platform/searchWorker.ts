/**
 * 探索の Worker を作る（GitHub Pages 版）。Vite が worker.ts を別のファイルにして配信する。
 * GAS 版は searchWorker.gas.ts（README.md）。
 */
export function createSearchWorker(): Worker {
  return new Worker(new URL('../compute/worker.ts', import.meta.url), {
    type: 'module',
    name: 'parking-search',
  });
}

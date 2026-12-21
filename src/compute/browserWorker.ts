/**
 * ブラウザの Worker を Comlink でつなぐ（Vite が worker.ts を別のチャンクにする）。
 */

import * as Comlink from 'comlink';
import type { WorkerHandle } from './searchClient';
import type { SearchWorkerApi } from './worker';

export function connectBrowserWorker(): WorkerHandle {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'parking-search',
  });
  const api = Comlink.wrap<SearchWorkerApi>(worker);
  return {
    init: (id, input, std, weights) => api.init(id, input, std, weights),
    fast: (id, batch) => api.fast(id, batch),
    bound: (id, batch) => api.bound(id, batch),
    full: (id, batch) => api.full(id, batch),
    terminate: () => {
      api[Comlink.releaseProxy]();
      worker.terminate();
    },
  };
}

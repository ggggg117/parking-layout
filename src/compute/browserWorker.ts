/**
 * ブラウザの Worker を Comlink でつなぐ（Vite が worker.ts を別のチャンクにする）。
 *
 * Worker のスクリプトを読み込めないときや、Worker の中で処理されていない例外が起きたとき、Comlink は返事を
 * 待ち続ける。そこで Worker の error・messageerror を受けて、返事を待っている呼び出しを WorkerFailure で
 * reject する（DECISIONS S-1）。
 */

import * as Comlink from 'comlink';
import { WorkerFailure, type WorkerHandle } from './searchClient';
import type { SearchWorkerApi } from './worker';

/** Worker の error の知らせを、画面に出す文にする（読み込みの失敗では message がないことが多い） */
export function describeWorkerError(e: Event): string {
  if (e instanceof ErrorEvent && e.message) {
    const where = e.filename ? `（${e.filename.split('/').pop() ?? ''}:${String(e.lineno)}）` : '';
    return `探索の計算（Worker）でエラーが起きました：${e.message}${where}`;
  }
  return '探索の計算（Worker）を読み込めませんでした';
}

export function connectBrowserWorker(): WorkerHandle {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'parking-search',
  });
  const api = Comlink.wrap<SearchWorkerApi>(worker);
  const failed = new Promise<never>((_, reject) => {
    worker.addEventListener('error', (e) => {
      console.error('探索の Worker のエラー', e);
      reject(new WorkerFailure(describeWorkerError(e)));
    });
    worker.addEventListener('messageerror', (e) => {
      console.error('探索の Worker とのデータの受け渡しの失敗', e);
      reject(new WorkerFailure('探索の計算（Worker）とのデータの受け渡しに失敗しました'));
    });
  });
  failed.catch(() => undefined); // 呼び出しごとに扱う
  const watch = <T>(p: Promise<T>): Promise<T> => Promise.race([p, failed]);
  return {
    ping: () => watch(api.ping()),
    init: (id, input, std, weights) => watch(api.init(id, input, std, weights)),
    fast: (id, batch) => watch(api.fast(id, batch)),
    bound: (id, batch) => watch(api.bound(id, batch)),
    full: (id, batch) => watch(api.full(id, batch)),
    terminate: () => {
      api[Comlink.releaseProxy]();
      worker.terminate();
    },
  };
}

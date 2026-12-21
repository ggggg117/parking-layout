/**
 * 探索の Worker を作る（GAS 版）。Worker のコードをアプリの中に入れ、Blob の URL から起動する。
 */
import SearchWorker from '../compute/worker.ts?worker&inline';

export function createSearchWorker(): Worker {
  return new SearchWorker({ name: 'parking-search' });
}

/**
 * MapLibre GL のワーカーの URL（GitHub Pages 版）。
 *
 * maplibre-gl 6 は `new Worker(new URL('maplibre-gl-worker.mjs', import.meta.url))`
 * でワーカーを探すが、Vite の dev サーバーは依存を事前バンドルするため
 * import.meta.url がずれ、"Worker failed to load" になる。
 * ワーカー本体（dist/maplibre-gl-worker.mjs）は import を持たない単一ファイルなので、
 * `?url` で配信 URL を得て setWorkerUrl に渡せば dev とビルドの両方で動く。
 * GAS 版は mapWorker.gas.ts（README.md）。
 */
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

export function mapWorkerUrl(): string {
  return workerUrl;
}

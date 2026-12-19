/**
 * MapLibre GL のワーカーの読み込み先を明示する。
 *
 * maplibre-gl 6 は `new Worker(new URL('maplibre-gl-worker.mjs', import.meta.url))`
 * でワーカーを探すが、Vite の dev サーバーは依存を事前バンドルするため
 * import.meta.url がずれ、"Worker failed to load" になる。
 * ワーカー本体（dist/maplibre-gl-worker.mjs）は import を持たない単一ファイルなので、
 * `?url` で配信 URL を得て setWorkerUrl に渡せば dev とビルドの両方で動く。
 *
 * 地図を作る前に必ず読み込むこと（MapView.tsx の先頭で import している）。
 */
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);

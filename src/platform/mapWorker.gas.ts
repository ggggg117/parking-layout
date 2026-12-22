/**
 * MapLibre GL のワーカーの URL（GAS 版）。ワーカー本体（import を持たない単一ファイル）を文字列として
 * アプリの中に入れ、Blob の URL にする。
 */
import workerSource from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';

let url: string | null = null;

export function mapWorkerUrl(): string {
  url ??= URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  return url;
}

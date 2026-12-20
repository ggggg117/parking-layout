/**
 * 表示中の地図（PNG の出力で使う）。MapView が作ったときに登録し、消すときに外す。
 */

import type { Map as MapLibreMap } from 'maplibre-gl';

let current: MapLibreMap | null = null;

export function registerMap(m: MapLibreMap | null): void {
  current = m;
}

export function registeredMap(): MapLibreMap | null {
  return current;
}

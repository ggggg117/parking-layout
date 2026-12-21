/**
 * 位置合わせ（M7-3）の地図の表示：取り込む図形（敷地・建物・除外エリア）と、取り込まない図面の線。
 * React には依存しない。座標は経緯度で受け取る。
 *
 * ほかのレイヤーより上に置く（位置合わせのあいだは、図形のドラッグを地図のほかの操作より優先する）。
 * 空中写真でも標準地図でも見えるよう、図形の線の下に白い縁を引く。
 */

import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { LngLat } from '../geo/projection';

export type AlignShapeKind = 'site' | 'building' | 'exclusion';

export interface AlignOverlayData {
  shapes: Array<{ kind: AlignShapeKind; ring: LngLat[] }>;
  /** 取り込まない線も含めた図面の線 */
  context: LngLat[][];
}

/** 図形のドラッグの判定に使うレイヤー */
export const ALIGN_FILL_LAYER = 'al-shapes-fill';

/**
 * ダイアログのプレビューと同じ色（styles.css の .pv-site など）。建物は、地図の今の敷地（オレンジ）と
 * 見分けるため紫にする
 */
export const ALIGN_COLORS = {
  site: '#0b5cad',
  building: '#ae3ec9',
  exclusion: '#495057',
  context: '#fab005',
  casing: '#ffffff',
} as const;

const ALIGN_LAYERS = ['al-context-line', ALIGN_FILL_LAYER, 'al-shapes-casing', 'al-shapes-line'];

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function closeRing(ring: LngLat[]): LngLat[] {
  const first = ring[0];
  return first ? [...ring, first] : ring;
}

export class AlignLayer {
  constructor(private readonly map: MapLibreMap) {
    map.addSource('al-context', { type: 'geojson', data: EMPTY });
    map.addSource('al-shapes', { type: 'geojson', data: EMPTY });
    const kindColor: ExpressionSpecification = [
      'match',
      ['get', 'kind'],
      'site',
      ALIGN_COLORS.site,
      'building',
      ALIGN_COLORS.building,
      ALIGN_COLORS.exclusion,
    ];
    map.addLayer({
      id: 'al-context-line',
      type: 'line',
      source: 'al-context',
      paint: { 'line-color': ALIGN_COLORS.context, 'line-width': 1, 'line-opacity': 0.85 },
    });
    map.addLayer({
      id: ALIGN_FILL_LAYER,
      type: 'fill',
      source: 'al-shapes',
      paint: { 'fill-color': kindColor, 'fill-opacity': 0.22 },
    });
    map.addLayer({
      id: 'al-shapes-casing',
      type: 'line',
      source: 'al-shapes',
      paint: { 'line-color': ALIGN_COLORS.casing, 'line-width': 4, 'line-opacity': 0.85 },
    });
    map.addLayer({
      id: 'al-shapes-line',
      type: 'line',
      source: 'al-shapes',
      paint: { 'line-color': kindColor, 'line-width': 2 },
    });
  }

  update(d: AlignOverlayData): void {
    this.set('al-shapes', {
      type: 'FeatureCollection',
      features: d.shapes.map((s) => ({
        type: 'Feature',
        properties: { kind: s.kind },
        geometry: { type: 'Polygon', coordinates: [closeRing(s.ring)] },
      })),
    });
    this.set('al-context', {
      type: 'FeatureCollection',
      features: d.context
        .filter((l) => l.length >= 2)
        .map((l) => ({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: l },
        })),
    });
  }

  /** 4 つのレイヤーをいちばん上に移す（あとから足されたレイヤーの下にならないように） */
  raise(): void {
    for (const id of ALIGN_LAYERS) if (this.map.getLayer(id)) this.map.moveLayer(id);
  }

  clear(): void {
    this.set('al-shapes', EMPTY);
    this.set('al-context', EMPTY);
  }

  private set(id: string, data: GeoJSON.FeatureCollection): void {
    const src = this.map.getSource(id) as GeoJSONSource | undefined;
    src?.setData(data);
  }
}

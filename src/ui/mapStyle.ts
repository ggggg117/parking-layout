/**
 * 地図のスタイル。背景は国土地理院のタイル。
 *
 * - 標準地図：ズーム 18 より下は画像のタイル（文字あり）。18 以上は最適化ベクトルタイルの線と面
 *   （画像のタイルは 18 までしかなく、それより上はぼやけるため。DECISIONS V-1〜V-4）
 * - 写真：シームレス空中写真（画像のタイル。18 まで）
 *
 * 文字のレイヤー（symbol）は使わないので、フォント（glyphs）と記号（sprite）のサーバーは不要。
 */

import type { LayerSpecification, Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import { UI } from '../config/ui';
import type { Basemap } from '../store/uiStore';
import gsiVector from './gsiVectorLayers.json';

/** 出典の文字（PNG の出力にも入れる） */
export const GSI_ATTRIBUTION_TEXT = '地理院タイル（国土地理院）';
export const GSI_VECTOR_ATTRIBUTION_TEXT = '国土地理院最適化ベクトルタイル';

export const GSI_ATTRIBUTION = `<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">${GSI_ATTRIBUTION_TEXT}</a>`;
const GSI_VECTOR_ATTRIBUTION = `<a href="https://github.com/gsi-cyberjapan/optimal_bvmap" target="_blank" rel="noopener">${GSI_VECTOR_ATTRIBUTION_TEXT}</a>`;

export const GSI_STD_TILES = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
export const GSI_PHOTO_TILES = 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg';
/** 最適化ベクトルタイル（PMTiles の 1 つのファイル。pmtiles:// は maplibreSetup.ts で登録） */
export const GSI_VECTOR_PMTILES =
  'https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles';

export const BASEMAP_LAYER = { std: 'gsi-std', photo: 'gsi-photo' } as const;
export const GSI_VECTOR_SOURCE = 'gsi-vector';

/** scripts/gen_gsi_vector_layers.py が作ったレイヤー（国土地理院のスタイルの線と面） */
interface VectorLayerJson {
  id: string;
  type: string;
  minzoom?: number;
  [key: string]: unknown;
}

/** 標準地図のズーム 18 以上のレイヤー。表示はどれも UI.vectorBasemapMinZoom から */
export function gsiVectorLayers(): LayerSpecification[] {
  const layers: readonly VectorLayerJson[] = gsiVector.layers;
  return layers.map(
    (l) =>
      ({
        ...l,
        source: GSI_VECTOR_SOURCE,
        minzoom: Math.max(l.minzoom ?? 0, UI.vectorBasemapMinZoom),
      }) as unknown as LayerSpecification,
  );
}

export const GSI_VECTOR_LAYER_IDS: readonly string[] = gsiVector.layers.map((l) => l.id);

export function createMapStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      'gsi-std': {
        type: 'raster',
        tiles: [GSI_STD_TILES],
        tileSize: 256,
        minzoom: 5,
        maxzoom: 18,
        attribution: GSI_ATTRIBUTION,
      },
      'gsi-photo': {
        type: 'raster',
        tiles: [GSI_PHOTO_TILES],
        tileSize: 256,
        minzoom: 2,
        maxzoom: 18,
        attribution: GSI_ATTRIBUTION,
      },
      [GSI_VECTOR_SOURCE]: {
        type: 'vector',
        tiles: [`pmtiles://${GSI_VECTOR_PMTILES}/{z}/{x}/{y}`],
        minzoom: 4,
        maxzoom: 16,
        attribution: GSI_VECTOR_ATTRIBUTION,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        // ベクトルタイルの標準地図は、国土地理院のスタイルと同じ白地
        paint: {
          'background-color': ['step', ['zoom'], '#f2efe9', UI.vectorBasemapMinZoom, '#ffffff'],
        },
      },
      {
        id: BASEMAP_LAYER.std,
        type: 'raster',
        source: 'gsi-std',
        maxzoom: UI.vectorBasemapMinZoom,
      },
      ...gsiVectorLayers(),
      {
        id: BASEMAP_LAYER.photo,
        type: 'raster',
        source: 'gsi-photo',
        layout: { visibility: 'none' },
      },
    ],
  };
}

/** レイヤーの表示の上限（maxzoom）に使う「上限なし」 */
const NO_MAX_ZOOM = 24;

/**
 * 背景を地図に反映する。vectorFailed（最適化ベクトルタイルを読めなかった）なら、標準地図は
 * どのズームでも画像のタイルにする（ズーム 18 より上は拡大して描く）。
 */
export function applyBasemap(map: MapLibreMap, basemap: Basemap, vectorFailed: boolean): void {
  const std = basemap === 'std';
  const vector = std && !vectorFailed;
  const show = (id: string, on: boolean) =>
    map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  show(BASEMAP_LAYER.std, std);
  map.setLayerZoomRange(BASEMAP_LAYER.std, 0, vector ? UI.vectorBasemapMinZoom : NO_MAX_ZOOM);
  for (const id of GSI_VECTOR_LAYER_IDS) show(id, vector);
  show(BASEMAP_LAYER.photo, basemap === 'photo');
}

/** いま見えている背景の出典（PNG の出力に入れる） */
export function basemapAttributionText(
  basemap: Basemap,
  vectorFailed: boolean,
  zoom: number,
): string {
  const vector = basemap === 'std' && !vectorFailed && zoom >= UI.vectorBasemapMinZoom;
  return vector ? GSI_VECTOR_ATTRIBUTION_TEXT : GSI_ATTRIBUTION_TEXT;
}

/** 初期表示（東京駅付近） */
export const INITIAL_VIEW = { center: [139.7671, 35.6812] as [number, number], zoom: 17 };

/**
 * 地図のスタイル。背景は国土地理院のタイル（標準地図／シームレス空中写真）。
 * 文字のレイヤー（symbol）は使わないので、フォント（glyphs）のサーバーは不要。
 */

import type { StyleSpecification } from 'maplibre-gl';

/** 出典の文字（PNG の出力にも入れる） */
export const GSI_ATTRIBUTION_TEXT = '地理院タイル（国土地理院）';

export const GSI_ATTRIBUTION = `<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">${GSI_ATTRIBUTION_TEXT}</a>`;

export const GSI_STD_TILES = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
export const GSI_PHOTO_TILES = 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg';

export const BASEMAP_LAYER = { std: 'gsi-std', photo: 'gsi-photo' } as const;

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
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#f2efe9' } },
      { id: BASEMAP_LAYER.std, type: 'raster', source: 'gsi-std' },
      {
        id: BASEMAP_LAYER.photo,
        type: 'raster',
        source: 'gsi-photo',
        layout: { visibility: 'none' },
      },
    ],
  };
}

/** 初期表示（東京駅付近） */
export const INITIAL_VIEW = { center: [139.7671, 35.6812] as [number, number], zoom: 17 };

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import { UI } from '../../src/config/ui';
import {
  BASEMAP_LAYER,
  GSI_ATTRIBUTION_TEXT,
  GSI_VECTOR_ATTRIBUTION_TEXT,
  GSI_VECTOR_LAYER_IDS,
  GSI_VECTOR_PMTILES,
  GSI_VECTOR_SOURCE,
  applyBasemap,
  basemapAttributionText,
  createMapStyle,
} from '../../src/ui/mapStyle';
import gsiVector from '../../src/ui/gsiVectorLayers.json';

describe('地図のスタイル（DECISIONS V-1〜V-4）', () => {
  const style = createMapStyle();
  const vectorLayers = style.layers.filter((l) => 'source' in l && l.source === GSI_VECTOR_SOURCE);

  it('最適化ベクトルタイルの層は、UI.vectorBasemapMinZoom と同じズームで作ってある', () => {
    expect(gsiVector.minZoom).toBe(UI.vectorBasemapMinZoom);
    expect(vectorLayers.length).toBe(gsiVector.layers.length);
    expect(vectorLayers.length).toBeGreaterThan(10);
  });

  it('ベクトルの層は線と面だけで、どれもズーム 18 以上だけに出す。文字・記号・模様は使わない', () => {
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    expect(style.layers.some((l) => l.type === 'symbol')).toBe(false);
    for (const l of vectorLayers) {
      expect(['fill', 'line']).toContain(l.type);
      expect(l.minzoom ?? 0).toBeGreaterThanOrEqual(UI.vectorBasemapMinZoom);
      if (l.maxzoom !== undefined) expect(l.maxzoom).toBeGreaterThan(UI.vectorBasemapMinZoom);
      const paint = JSON.stringify('paint' in l ? l.paint : {});
      expect(paint).not.toMatch(/-pattern/);
      expect(l.id).toMatch(/^gsi-vector-\d+$/);
    }
    expect(new Set(style.layers.map((l) => l.id)).size).toBe(style.layers.length);
  });

  it('画像の標準地図はズーム 18 の手前まで。ベクトルは PMTiles を pmtiles:// で読む', () => {
    const std = style.layers.find((l) => l.id === BASEMAP_LAYER.std);
    expect(std?.maxzoom).toBe(UI.vectorBasemapMinZoom);
    const src = style.sources[GSI_VECTOR_SOURCE];
    expect(src?.type).toBe('vector');
    expect(src && 'tiles' in src ? src.tiles : []).toEqual([
      `pmtiles://${GSI_VECTOR_PMTILES}/{z}/{x}/{y}`,
    ]);
    // 写真はベクトルより上に重ねる（写真のときはベクトルを隠す）
    const ids = style.layers.map((l) => l.id);
    expect(ids.indexOf(BASEMAP_LAYER.photo)).toBeGreaterThan(
      ids.indexOf(GSI_VECTOR_LAYER_IDS.at(-1) ?? ''),
    );
  });
});

describe('背景の切り替え', () => {
  /** setLayoutProperty と setLayerZoomRange だけを記録する地図 */
  function fakeMap() {
    const visibility = new Map<string, string>();
    const zoomRange = new Map<string, [number, number]>();
    const map = {
      setLayoutProperty: (id: string, _key: string, v: string) => visibility.set(id, v),
      setLayerZoomRange: (id: string, min: number, max: number) => zoomRange.set(id, [min, max]),
    } as unknown as MapLibreMap;
    return { map, visibility, zoomRange };
  }

  it('標準地図：ズーム 18 より下は画像、18 以上はベクトル', () => {
    const { map, visibility, zoomRange } = fakeMap();
    applyBasemap(map, 'std', false);
    expect(visibility.get(BASEMAP_LAYER.std)).toBe('visible');
    expect(zoomRange.get(BASEMAP_LAYER.std)).toEqual([0, UI.vectorBasemapMinZoom]);
    for (const id of GSI_VECTOR_LAYER_IDS) expect(visibility.get(id)).toBe('visible');
    expect(visibility.get(BASEMAP_LAYER.photo)).toBe('none');
  });

  it('ベクトルを読めなかったら、標準地図はどのズームでも画像', () => {
    const { map, visibility, zoomRange } = fakeMap();
    applyBasemap(map, 'std', true);
    expect(visibility.get(BASEMAP_LAYER.std)).toBe('visible');
    const [, max] = zoomRange.get(BASEMAP_LAYER.std) ?? [0, 0];
    expect(max).toBeGreaterThan(21); // 地図の最大のズーム（MapView の maxZoom）より上
    for (const id of GSI_VECTOR_LAYER_IDS) expect(visibility.get(id)).toBe('none');
  });

  it('写真：標準地図（画像・ベクトル）は隠す', () => {
    for (const failed of [false, true]) {
      const { map, visibility } = fakeMap();
      applyBasemap(map, 'photo', failed);
      expect(visibility.get(BASEMAP_LAYER.photo)).toBe('visible');
      expect(visibility.get(BASEMAP_LAYER.std)).toBe('none');
      for (const id of GSI_VECTOR_LAYER_IDS) expect(visibility.get(id)).toBe('none');
    }
  });

  it('PNG の出典は、いま見えている背景のもの', () => {
    const z = UI.vectorBasemapMinZoom;
    expect(basemapAttributionText('std', false, z)).toBe(GSI_VECTOR_ATTRIBUTION_TEXT);
    expect(basemapAttributionText('std', false, z + 1.5)).toBe(GSI_VECTOR_ATTRIBUTION_TEXT);
    expect(basemapAttributionText('std', false, z - 0.01)).toBe(GSI_ATTRIBUTION_TEXT);
    expect(basemapAttributionText('std', true, z + 1)).toBe(GSI_ATTRIBUTION_TEXT);
    expect(basemapAttributionText('photo', false, z + 1)).toBe(GSI_ATTRIBUTION_TEXT);
  });
});

describe('E2E 用の PMTiles（scripts/gen_pmtiles_fixture.ts）', () => {
  const buf = readFileSync(path.resolve('tests/fixtures/gsi_vector_tokyo.pmtiles'));
  const source: Source = {
    getKey: () => 'fixture',
    getBytes: async (offset: number, length: number): Promise<RangeResponse> => {
      const b = buf.subarray(offset, offset + length);
      return { data: Uint8Array.from(b).buffer };
    },
  };

  it('pmtiles で読め、東京駅付近のタイルに建物（BldA）がある。ほかのタイルはない', async () => {
    const p = new PMTiles(source);
    const h = await p.getHeader();
    expect([h.specVersion, h.minZoom, h.maxZoom, h.tileType]).toEqual([3, 16, 16, 1]);
    const tile = await p.getZxy(16, 58211, 25806);
    expect(tile).toBeDefined();
    expect(Buffer.from(tile?.data ?? new ArrayBuffer(0)).includes('BldA')).toBe(true);
    expect(await p.getZxy(16, 58212, 25806)).toBeUndefined();
  });
});

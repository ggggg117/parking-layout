/**
 * Terra Draw（MapLibre アダプタ）で敷地の多角形を描く・頂点を動かすためのコントローラー。
 * React には依存しない。座標は経緯度で受け渡しする（平面直角座標への変換は呼び出し側で行う）。
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  TerraDraw,
  TerraDrawPolygonMode,
  TerraDrawSelectMode,
  ValidateNotSelfIntersecting,
  type GeoJSONStoreFeatures,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import type { LngLat } from '../geo/projection';

type FeatureId = string | number;

export interface SiteDrawCallbacks {
  /** 作図中（カーソルに追従する頂点を含む） */
  onDraft: (lngLats: LngLat[]) => void;
  /** 多角形を閉じた */
  onDrawn: (lngLats: LngLat[]) => void;
  /** 頂点のドラッグ・追加・削除が終わった */
  onEdited: (lngLats: LngLat[]) => void;
}

const SITE_COLOR = '#e8590c';
/** 経緯度の比較の許容誤差（約 0.01mm） */
const LNGLAT_EPS = 1e-10;

function ringOf(feature: GeoJSONStoreFeatures | undefined): LngLat[] {
  if (!feature) return [];
  const g = feature.geometry;
  let coords: number[][] = [];
  if (g.type === 'Polygon') coords = (g.coordinates[0] ?? []) as number[][];
  else if (g.type === 'LineString') coords = g.coordinates as number[][];
  const out: LngLat[] = [];
  for (const c of coords) {
    const lng = c[0];
    const lat = c[1];
    if (lng === undefined || lat === undefined) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - lng) < LNGLAT_EPS && Math.abs(last[1] - lat) < LNGLAT_EPS)
      continue;
    out.push([lng, lat]);
  }
  // 閉じ頂点を取り除く
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last) {
    if (Math.abs(first[0] - last[0]) < LNGLAT_EPS && Math.abs(first[1] - last[1]) < LNGLAT_EPS)
      out.pop();
  }
  return out;
}

function sameRing(a: LngLat[], b: LngLat[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    return !!q && Math.abs(p[0] - q[0]) < LNGLAT_EPS && Math.abs(p[1] - q[1]) < LNGLAT_EPS;
  });
}

/**
 * Terra Draw に渡す座標の小数桁。これより細かい座標は検証で拒否される（例外になる）。
 * 1e-10 度は約 0.01mm なので、計算（平面直角座標）の精度には影響しない。
 */
const COORDINATE_PRECISION = 10;
const PRECISION_FACTOR = 10 ** COORDINATE_PRECISION;

function roundCoord(v: number): number {
  return Math.round(v * PRECISION_FACTOR) / PRECISION_FACTOR;
}

function polygonFeature(id: FeatureId, ring: LngLat[]): GeoJSONStoreFeatures {
  const closed = [...ring, ring[0] as LngLat].map(([lng, lat]) => [
    roundCoord(lng),
    roundCoord(lat),
  ]);
  return {
    id,
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [closed] },
    properties: { mode: 'polygon' },
  };
}

export class SiteDrawController {
  private readonly draw: TerraDraw;
  private siteId: FeatureId | null = null;
  private drawingId: FeatureId | null = null;

  constructor(
    map: MapLibreMap,
    private readonly cb: SiteDrawCallbacks,
  ) {
    const adapter = new TerraDrawMapLibreGLAdapter({
      map,
      coordinatePrecision: COORDINATE_PRECISION,
    });
    const styles = {
      fillColor: SITE_COLOR,
      fillOpacity: 0.12,
      outlineColor: SITE_COLOR,
      outlineWidth: 3,
    } as const;
    this.draw = new TerraDraw({
      adapter,
      modes: [
        new TerraDrawPolygonMode({
          styles,
          validation: (feature) => ValidateNotSelfIntersecting(feature),
          keyEvents: { cancel: 'Escape', finish: 'Enter' },
        }),
        new TerraDrawSelectMode({
          flags: {
            polygon: {
              feature: {
                draggable: false,
                validation: (feature) => ValidateNotSelfIntersecting(feature),
                coordinates: { draggable: true, midpoints: true, deletable: true },
              },
            },
          },
          styles: {
            selectedPolygonColor: SITE_COLOR,
            selectedPolygonFillOpacity: 0.12,
            selectedPolygonOutlineColor: SITE_COLOR,
            selectedPolygonOutlineWidth: 3,
            selectionPointColor: '#ffffff',
            selectionPointOutlineColor: SITE_COLOR,
            selectionPointWidth: 5,
            midPointColor: SITE_COLOR,
            midPointOutlineColor: '#ffffff',
          },
        }),
      ],
    });
    this.draw.start();
    this.draw.on('change', this.handleChange);
    this.draw.on('finish', this.handleFinish);
  }

  private handleChange = (ids: FeatureId[]): void => {
    if (this.draw.getMode() !== 'polygon') return;
    for (const id of ids) {
      const f = this.draw.getSnapshotFeature(id);
      if (!f || f.properties.mode !== 'polygon') continue;
      if (f.geometry.type !== 'Polygon' && f.geometry.type !== 'LineString') continue;
      this.drawingId = id;
      this.cb.onDraft(ringOf(f));
      return;
    }
  };

  private handleFinish = (id: FeatureId, context: { mode: string; action: string }): void => {
    const f = this.draw.getSnapshotFeature(id);
    if (!f) return;
    if (context.mode === 'polygon' && context.action === 'draw') {
      // 以前の敷地は消し、描いた多角形を新しい敷地にする
      if (this.siteId !== null && this.siteId !== id) this.safeRemove(this.siteId);
      this.siteId = id;
      this.drawingId = null;
      this.cb.onDrawn(ringOf(f));
      return;
    }
    if (id === this.siteId) this.cb.onEdited(ringOf(f));
  };

  private safeRemove(id: FeatureId): void {
    if (this.draw.getSnapshotFeature(id)) this.draw.removeFeatures([id]);
  }

  /** 新しく描き始める（既存の敷地は、描き終わるまで残す） */
  startDrawing(): void {
    if (this.siteId !== null) this.draw.deselectFeature(this.siteId);
    this.draw.setMode('polygon');
  }

  /** 作図をやめる */
  cancelDrawing(): void {
    if (this.drawingId !== null) this.safeRemove(this.drawingId);
    this.drawingId = null;
    this.cb.onDraft([]);
    this.enterEditMode();
  }

  /** 敷地を選択して頂点を動かせる状態にする */
  enterEditMode(): void {
    this.draw.setMode('select');
    if (this.siteId !== null && this.draw.getSnapshotFeature(this.siteId)) {
      this.draw.selectFeature(this.siteId);
    }
  }

  /** 現在の敷地の経緯度 */
  currentSite(): LngLat[] {
    return this.siteId === null ? [] : ringOf(this.draw.getSnapshotFeature(this.siteId));
  }

  /**
   * ストアの敷地を地図に反映する。null なら消す。
   * すでに同じ形なら何もしない（Terra Draw → ストア → Terra Draw のループを防ぐ）。
   */
  showSite(ring: LngLat[] | null): void {
    if (this.draw.getMode() === 'polygon') return;
    if (!ring || ring.length < 3) {
      if (this.siteId !== null) this.safeRemove(this.siteId);
      this.siteId = null;
      return;
    }
    if (this.siteId !== null && this.draw.getSnapshotFeature(this.siteId)) {
      if (sameRing(this.currentSite(), ring)) return;
      const f = polygonFeature(this.siteId, ring);
      this.draw.updateFeatureGeometry(this.siteId, f.geometry);
      return;
    }
    const id = this.draw.getFeatureId();
    const result = this.draw.addFeatures([polygonFeature(id, ring)]);
    if (result[0]?.valid) {
      this.siteId = id;
      this.enterEditMode();
    }
  }

  destroy(): void {
    this.draw.off('change', this.handleChange);
    this.draw.off('finish', this.handleFinish);
    this.draw.stop();
  }
}

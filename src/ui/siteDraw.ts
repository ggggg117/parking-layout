/**
 * Terra Draw（MapLibre アダプタ）で敷地と除外エリアの多角形を描く・頂点を動かすためのコントローラー。
 * React には依存しない。座標は経緯度で受け渡しする（平面直角座標への変換は呼び出し側で行う）。
 *
 * 敷地は 'polygon' モード、除外エリアは 'exclusion' モード（同じ多角形の作図モードを名前を変えて
 * もう 1 つ作ったもの）で描く。除外エリアの地物の id は、ストアの除外エリアの id と同じにする。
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
  /** 敷地の作図中（カーソルに追従する頂点を含む） */
  onDraft: (lngLats: LngLat[]) => void;
  /** 敷地の多角形を閉じた */
  onDrawn: (lngLats: LngLat[]) => void;
  /** 敷地の頂点のドラッグ・追加・削除が終わった */
  onEdited: (lngLats: LngLat[]) => void;
  /** 除外エリアの多角形を閉じた */
  onExclusionDrawn: (id: string, lngLats: LngLat[]) => void;
  /** 除外エリアの頂点のドラッグ・追加・削除が終わった */
  onExclusionEdited: (id: string, lngLats: LngLat[]) => void;
}

export type DrawTarget = 'site' | 'exclusion';

const SITE_COLOR = '#e8590c';
const EXCLUSION_COLOR = '#c92a2a';
const EXCLUSION_MODE = 'exclusion';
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

function polygonFeature(
  id: FeatureId,
  ring: LngLat[],
  mode: string = 'polygon',
): GeoJSONStoreFeatures {
  const closed = [...ring, ring[0] as LngLat].map(([lng, lat]) => [
    roundCoord(lng),
    roundCoord(lat),
  ]);
  return {
    id,
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [closed] },
    properties: { mode },
  };
}

/** 選択中の多角形の色（敷地はオレンジ、除外エリアは赤） */
function colorOf(f: GeoJSONStoreFeatures): `#${string}` {
  return f.properties.mode === EXCLUSION_MODE ? EXCLUSION_COLOR : SITE_COLOR;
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
    const validation = (feature: GeoJSONStoreFeatures) => ValidateNotSelfIntersecting(feature);
    const editFlags = {
      feature: {
        draggable: false,
        validation,
        coordinates: { draggable: true, midpoints: true, deletable: true },
      },
    };
    this.draw = new TerraDraw({
      adapter,
      modes: [
        new TerraDrawPolygonMode({
          styles,
          validation,
          keyEvents: { cancel: 'Escape', finish: 'Enter' },
        }),
        new TerraDrawPolygonMode({
          modeName: EXCLUSION_MODE,
          styles: {
            fillColor: EXCLUSION_COLOR,
            fillOpacity: 0.25,
            outlineColor: EXCLUSION_COLOR,
            outlineWidth: 2,
          },
          validation,
          keyEvents: { cancel: 'Escape', finish: 'Enter' },
        }),
        new TerraDrawSelectMode({
          flags: { polygon: editFlags, [EXCLUSION_MODE]: editFlags },
          styles: {
            selectedPolygonColor: colorOf,
            selectedPolygonFillOpacity: 0.15,
            selectedPolygonOutlineColor: colorOf,
            selectedPolygonOutlineWidth: 3,
            selectionPointColor: '#ffffff',
            selectionPointOutlineColor: colorOf,
            selectionPointWidth: 5,
            midPointColor: colorOf,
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
    const mode = this.draw.getMode();
    if (mode !== 'polygon' && mode !== EXCLUSION_MODE) return;
    for (const id of ids) {
      const f = this.draw.getSnapshotFeature(id);
      if (!f || f.properties.mode !== mode) continue;
      if (f.geometry.type !== 'Polygon' && f.geometry.type !== 'LineString') continue;
      this.drawingId = id;
      if (mode === 'polygon') this.cb.onDraft(ringOf(f));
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
    if (context.mode === EXCLUSION_MODE && context.action === 'draw') {
      this.drawingId = null;
      this.cb.onExclusionDrawn(String(id), ringOf(f));
      return;
    }
    if (id === this.siteId) this.cb.onEdited(ringOf(f));
    else if (f.properties.mode === EXCLUSION_MODE) this.cb.onExclusionEdited(String(id), ringOf(f));
  };

  private safeRemove(id: FeatureId): void {
    if (this.draw.getSnapshotFeature(id)) this.draw.removeFeatures([id]);
  }

  /** 新しく描き始める（既存の敷地は、描き終わるまで残す） */
  startDrawing(target: DrawTarget = 'site'): void {
    this.deselectAll();
    this.draw.setMode(target === 'site' ? 'polygon' : EXCLUSION_MODE);
  }

  private deselectAll(): void {
    for (const f of this.draw.getSnapshot()) {
      if (f.properties.selected) this.draw.deselectFeature(f.id as FeatureId);
    }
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
    if (this.draw.getMode() !== 'select') this.draw.setMode('select');
    if (this.siteId !== null && this.draw.getSnapshotFeature(this.siteId)) {
      this.draw.selectFeature(this.siteId);
    }
  }

  /**
   * 選択のモードにするが、敷地は選ばない（案を地図に表示しているとき）。
   * 敷地の辺の中点の印が辺に沿った区画に重なり、区画を押したつもりで頂点を足してしまうため。
   * 敷地の内側の区画でない場所（車路など）を押すと、敷地を選んで頂点を動かせる
   */
  enterSelectModeWithoutSite(): void {
    if (this.draw.getMode() !== 'select') this.draw.setMode('select');
    this.deselectAll();
  }

  /** 除外エリアを選択して頂点を動かせる状態にする */
  selectExclusion(id: string): void {
    if (this.draw.getMode() !== 'select') this.draw.setMode('select');
    if (!this.draw.getSnapshotFeature(id)) return;
    this.deselectAll();
    this.draw.selectFeature(id);
  }

  /**
   * 地図のクリックを Terra Draw に渡さない（出入口を置くあいだ）。
   * 選択した敷地の辺の中点の印をクリックして頂点を足してしまわないようにする。
   */
  pause(): void {
    if (this.draw.getMode() !== 'static') this.draw.setMode('static');
  }

  /** 描画中かどうか（敷地または除外エリア） */
  isDrawing(): boolean {
    const m = this.draw.getMode();
    return m === 'polygon' || m === EXCLUSION_MODE;
  }

  /**
   * ストアの除外エリアを地図に反映する。地図にあってストアにないものは消し、
   * 形が違うものは更新し、ないものは追加する。
   */
  showExclusions(items: ReadonlyArray<{ id: string; ring: LngLat[] }>): void {
    if (this.isDrawing()) return;
    const want = new Map(items.map((x) => [x.id, x.ring]));
    for (const f of this.draw.getSnapshot()) {
      if (f.properties.mode !== EXCLUSION_MODE) continue;
      if (!want.has(String(f.id))) this.safeRemove(f.id as FeatureId);
    }
    const toAdd: GeoJSONStoreFeatures[] = [];
    for (const { id, ring } of items) {
      if (ring.length < 3) continue;
      const cur = this.draw.getSnapshotFeature(id);
      if (cur) {
        if (!sameRing(ringOf(cur), ring)) {
          this.draw.updateFeatureGeometry(id, polygonFeature(id, ring, EXCLUSION_MODE).geometry);
        }
      } else {
        toAdd.push(polygonFeature(id, ring, EXCLUSION_MODE));
      }
    }
    if (toAdd.length > 0) this.draw.addFeatures(toAdd);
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
    if (this.isDrawing()) return;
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

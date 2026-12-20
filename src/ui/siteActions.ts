/**
 * 敷地の作図・編集の操作（地図と入力パネルの両方から使う）。
 * ストアの更新と、系番号の自動判定（国土地理院の逆ジオコーダ）をまとめる。
 */

import type { PlaneZone, Ring } from '../domain/types';
import {
  detectZone,
  nearestZoneByOrigin,
  ringToLngLat,
  ringToPlane,
  toLngLat,
  toPlane,
  type LngLat,
} from '../geo/projection';
import { isSimpleRing, ringCentroid } from '../geo/polygon';
import { ringFromLegs } from '../geo/siteMetrics';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import type { SiteDrawController } from './siteDraw';

let controller: SiteDrawController | null = null;

export function registerSiteDraw(c: SiteDrawController | null): void {
  controller = c;
}

export function getSiteDraw(): SiteDrawController | null {
  return controller;
}

function centroidLngLat(lngLats: LngLat[]): LngLat {
  const lng = lngLats.reduce((s, p) => s + p[0], 0) / lngLats.length;
  const lat = lngLats.reduce((s, p) => s + p[1], 0) / lngLats.length;
  return [lng, lat];
}

let detectionSeq = 0;

/** 敷地の重心から系番号を自動判定し、結果に合わせて座標を変換し直す */
export async function runZoneDetection(): Promise<void> {
  const site = useProjectStore.getState().project.site;
  if (!site) return;
  const seq = ++detectionSeq;
  const c = ringCentroid(site.boundary.outer);
  const ll = toLngLat(c, site.epsgZone);
  useUiStore.getState().setZoneDetection({ status: 'running', result: null });
  const result = await detectZone(ll);
  if (seq !== detectionSeq) return; // 新しい判定が始まっていたら捨てる
  const st = useProjectStore.getState();
  if (!st.project.site) return;
  // 判定中に手動で系を選んだ場合は、手動の選択を優先する
  if (st.project.zoneSource !== 'manual') st.setZone(result.zone, result.source);
  useUiStore.getState().setZoneDetection({ status: 'done', result });
}

/** 地図上で多角形を閉じた */
export function finishDrawing(lngLats: LngLat[]): void {
  const ui = useUiStore.getState();
  ui.setDraft([]);
  if (lngLats.length < 3) {
    ui.setNotice('頂点が 3 つ未満のため、敷地にできませんでした。');
    ui.setDrawMode(useProjectStore.getState().project.site ? 'editing' : 'idle');
    return;
  }
  const [lng, lat] = centroidLngLat(lngLats);
  const zone = nearestZoneByOrigin(lng, lat);
  const ring = ringToPlane(lngLats, zone);
  useProjectStore.getState().setSiteOuter(ring, zone, 'provisional');
  ui.setDrawMode('editing');
  ui.setNotice(null);
  controller?.enterEditMode();
  void runZoneDetection();
}

/** 地図上で頂点を動かした・追加した・削除した */
export function applyMapEdit(lngLats: LngLat[]): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  if (!site) return;
  const ring = ringToPlane(lngLats, site.epsgZone);
  if (lngLats.length < 3 || !isSimpleRing(ring)) {
    useUiStore.getState().setNotice('辺が交差するため、その位置には動かせません。');
    controller?.showSite(ringToLngLat(site.boundary.outer, site.epsgZone));
    return;
  }
  st.setSiteOuter(ring, site.epsgZone, st.project.zoneSource);
  useUiStore.getState().setNotice(null);
}

/** 数値で作図：開始点（経緯度）と、長さ・方位角の列から敷地を作る */
export function createSiteFromLegs(
  startLngLat: LngLat,
  legs: ReadonlyArray<{ lengthM: number; bearingDeg: number }>,
): boolean {
  const zone: PlaneZone = nearestZoneByOrigin(startLngLat[0], startLngLat[1]);
  const start = toPlane(startLngLat, zone);
  const ring: Ring = ringFromLegs(start, legs);
  const ui = useUiStore.getState();
  if (ring.length < 3 || !isSimpleRing(ring)) {
    ui.setNotice('辺が交差するか、頂点が 3 つ未満のため、敷地にできません。');
    return false;
  }
  useProjectStore.getState().setSiteOuter(ring, zone, 'provisional');
  ui.setDrawMode('editing');
  ui.setNotice(null);
  void runZoneDetection();
  return true;
}

export function startDrawing(): void {
  useUiStore.getState().setNotice(null);
  useUiStore.getState().setDrawMode('drawing');
  controller?.startDrawing();
}

export function cancelDrawing(): void {
  controller?.cancelDrawing();
  useUiStore.getState().setDrawMode(useProjectStore.getState().project.site ? 'editing' : 'idle');
}

export function clearSite(): void {
  useProjectStore.getState().clearSite();
  useUiStore.getState().setZoneDetection({ status: 'idle', result: null });
  useUiStore.getState().setDrawMode('idle');
}

export function setZoneManually(zone: PlaneZone): void {
  detectionSeq++; // 実行中の自動判定の結果は使わない
  useProjectStore.getState().setZone(zone, 'manual');
  useUiStore.getState().setZoneDetection({ status: 'idle', result: null });
}

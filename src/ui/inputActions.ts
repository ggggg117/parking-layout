/**
 * 建物・出入口・除外エリアの操作（地図と入力パネルの両方から使う）。
 * 幾何の計算は domain/ の純粋関数に任せ、ここではストアを更新するだけにする。
 */

import type { Standards } from '../config/standards';
import type { BuildingPreset } from '../config/buildingPresets';
import type { Building, Entrance, Ring } from '../domain/types';
import { defaultBuildingPlacement } from '../domain/building';
import { placeOnRoadEdge } from '../domain/entrance';
import { toPlane, type LngLat } from '../geo/projection';
import { add, normalizeDeg360, rotate, vec, type Vec2 } from '../geo/vec';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { getSiteDraw } from './siteActions';

/** 回転角を 0.1° 単位に丸める（画面の表示とそろえる） */
export function roundRotation(deg: number): number {
  return normalizeDeg360(Math.round(deg * 10) / 10);
}

/** 建物を置く（プリセット）。すでにあれば大きさだけ替え、位置と向きは保つ */
export function placeBuildingPreset(preset: BuildingPreset, std: Standards): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  if (!site) return;
  const cur = st.project.building;
  if (cur) {
    st.updateBuilding({ widthM: preset.widthM, depthM: preset.depthM });
    return;
  }
  const { center, rotationDeg } = defaultBuildingPlacement(site.boundary.outer, site.roadEdges);
  const b: Building = {
    center,
    widthM: preset.widthM,
    depthM: preset.depthM,
    rotationDeg: roundRotation(rotationDeg),
    entranceSide: 'front',
    walkwayM: { ...std.defaults.walkwayM },
  };
  st.setBuilding(b);
}

/** 建物の正面を、いちばん長い道路の辺に向け直す */
export function faceBuildingToRoad(): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  if (!site || !st.project.building || site.roadEdges.length === 0) return;
  const { rotationDeg } = defaultBuildingPlacement(site.boundary.outer, site.roadEdges);
  st.updateBuilding({ rotationDeg: roundRotation(rotationDeg) });
}

/** 経緯度を、敷地の系の平面直角座標にする */
export function lngLatToSitePlane(ll: LngLat): Vec2 | null {
  const site = useProjectStore.getState().project.site;
  return site ? toPlane(ll, site.epsgZone) : null;
}

/** 地図のクリックで出入口を置く（いちばん近い道路の辺にスナップする） */
export function placeEntranceAt(ll: LngLat, std: Standards): boolean {
  const st = useProjectStore.getState();
  const site = st.project.site;
  const ui = useUiStore.getState();
  if (!site) return false;
  const p = toPlane(ll, site.epsgZone);
  const widthM = std.entranceWidthM;
  const pos = placeOnRoadEdge(site.boundary.outer, site.roadEdges, p, widthM);
  if (!pos) {
    ui.setNotice('道路に接する辺がありません。辺の表の「道路」に印を付けてください。');
    return false;
  }
  const e: Entrance = { id: crypto.randomUUID(), ...pos, widthM, kind: 'both' };
  st.addEntrance(e);
  ui.setNotice(null);
  return true;
}

/** 出入口を地図上で動かす（いちばん近い道路の辺にスナップする） */
export function moveEntranceTo(id: string, ll: LngLat): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  const e = st.project.entrances.find((x) => x.id === id);
  if (!site || !e) return;
  const p = toPlane(ll, site.epsgZone);
  const pos = placeOnRoadEdge(site.boundary.outer, site.roadEdges, p, e.widthM);
  if (pos) st.updateEntrance(id, pos);
}

/** 道路の辺の印を替える。印を外して消えた出入口があれば知らせる */
export function toggleRoadEdge(i: number, on: boolean): void {
  const removed = useProjectStore.getState().setRoadEdge(i, on);
  useUiStore
    .getState()
    .setNotice(removed > 0 ? `辺 ${i + 1} の出入口 ${removed} か所を削除しました。` : null);
}

/** 数値で除外エリア（長方形）を足す。中心・幅（東西）・奥行き（南北）・回転角（反時計回り） */
export function addRectExclusion(
  center: Vec2,
  widthM: number,
  depthM: number,
  rotationDeg: number,
): string | null {
  if (!(widthM > 0) || !(depthM > 0)) return null;
  const hw = widthM / 2;
  const hd = depthM / 2;
  const ring: Ring = [vec(-hw, -hd), vec(hw, -hd), vec(hw, hd), vec(-hw, hd)].map((p) =>
    add(center, rotate(p, rotationDeg)),
  );
  const id = crypto.randomUUID();
  useProjectStore.getState().addExclusion({ id, polygon: ring });
  return id;
}

export function removeExclusion(id: string): void {
  useProjectStore.getState().removeExclusion(id);
  const ui = useUiStore.getState();
  if (ui.selectedExclusionId === id) {
    ui.setSelectedExclusionId(null);
    getSiteDraw()?.enterEditMode();
  }
}

/** 出入口を地図のクリックで置くモードの開始・終了 */
export function setPlacingEntrance(on: boolean): void {
  const ui = useUiStore.getState();
  if (on && ui.drawMode === 'drawing') return;
  ui.setPlacing(on ? 'entrance' : 'none');
  ui.setNotice(null);
}

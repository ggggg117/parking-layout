/**
 * 建物・出入口・除外エリアの操作（地図と入力パネルの両方から使う）。
 * 幾何の計算は domain/ の純粋関数に任せ、ここではストアを更新するだけにする。
 */

import type { Standards } from '../config/standards';
import type { BuildingPreset } from '../config/buildingPresets';
import type { BuildingShape, Entrance, Ring } from '../domain/types';
import {
  createPolygonBuilding,
  createRectBuilding,
  defaultBuildingPlacement,
  rotationFacingEntrance,
} from '../domain/building';
import { isSimpleRing, ringCentroid, signedArea } from '../geo/polygon';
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

/**
 * 建物を置く（プリセット）。プリセットの間口は入口のある辺（正面）の長さにする。
 * すでに長方形の建物があれば大きさだけ替え、位置・向き・入口は保つ。多角形の建物なら、中心と回転角を保ち、
 * 長方形に置き換える（入口は正面の辺の中点に戻す）
 */
export function placeBuildingPreset(preset: BuildingPreset, std: Standards): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  if (!site) return;
  const cur = st.project.building;
  if (cur?.shape.kind === 'rect') {
    st.updateBuilding({ shape: rectShapeWithFrontage(cur.entrance.edgeIndex, preset) });
    return;
  }
  if (cur) {
    st.updateBuilding({
      shape: { kind: 'rect', widthM: preset.widthM, depthM: preset.depthM },
      entrance: { edgeIndex: 2, t: 0.5 },
    });
    return;
  }
  const { center, facing } = defaultBuildingPlacement(site.boundary.outer, site.roadEdges);
  const b = createRectBuilding({
    center,
    widthM: preset.widthM,
    depthM: preset.depthM,
    rotationDeg: 0,
    walkwayM: std.defaults.walkwayM,
  });
  st.setBuilding({
    ...b,
    rotationDeg: facing ? roundRotation(rotationFacingEntrance(b, facing)) : 0,
  });
}

/**
 * 長方形の外形。入口が辺 edgeIndex にあるとき、その辺の長さが間口になるようにする
 * （辺 0・2 は幅、辺 1・3 は奥行きの向き）
 */
export function rectShapeWithFrontage(
  edgeIndex: number,
  size: { widthM: number; depthM: number },
): BuildingShape {
  return edgeIndex % 2 === 0
    ? { kind: 'rect', widthM: size.widthM, depthM: size.depthM }
    : { kind: 'rect', widthM: size.depthM, depthM: size.widthM };
}

/** 建物の正面（入口のある辺）を、いちばん長い道路の辺に向け直す */
export function faceBuildingToRoad(): void {
  const st = useProjectStore.getState();
  const site = st.project.site;
  const b = st.project.building;
  if (!site || !b || site.roadEdges.length === 0) return;
  const { facing } = defaultBuildingPlacement(site.boundary.outer, site.roadEdges);
  if (!facing) return;
  st.updateBuilding({ rotationDeg: roundRotation(rotationFacingEntrance(b, facing)) });
}

/**
 * 数値で多角形の建物を置く（テスト用・L 字など）。点は敷地の重心からの東・北の距離 [m]。
 * 歩行帯の幅は、建物があればその値を、なければ既定値を使う。置けなければ理由を返す
 */
export function placePolygonBuilding(points: readonly Vec2[], std: Standards): string | null {
  const st = useProjectStore.getState();
  const site = st.project.site;
  if (!site) return '先に敷地を入力してください。';
  if (points.length < 3) return '頂点を 3 つ以上入力してください。';
  const origin = ringCentroid(site.boundary.outer);
  const ring: Ring = points.map((p) => add(origin, p));
  if (!isSimpleRing(ring)) return '辺どうしが交わらない形にしてください。';
  if (!(Math.abs(signedArea(ring)) > 0)) return '面積のある形にしてください。';
  const walkwayM = st.project.building?.walkwayM ?? std.defaults.walkwayM;
  st.setBuilding(createPolygonBuilding(ring, walkwayM));
  return null;
}

/** 「x, y」の行（東・北の距離 [m]）を読む。読めない行があれば null */
export function parsePolygonText(text: string): Vec2[] | null {
  const out: Vec2[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const parts = line.split(/[\s,、，]+/).filter((x) => x !== '');
    if (parts.length !== 2) return null;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push(vec(x, y));
  }
  return out;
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

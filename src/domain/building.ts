/**
 * 建物の幾何（純粋関数）。
 *
 * 建物の向きの定義（設計書 T7）：
 *   - widthM はローカル x 方向、depthM はローカル y 方向の長さ
 *   - rotationDeg は東から反時計回り（ローカル x 軸の向き）
 *   - front = ローカル +y 側、back = −y、right = +x、left = −x
 *     （建物の内側から正面を見たときの左右）
 *   - 建物の入口は entranceSide の辺の中点
 */

import type { Building, BuildingSide, PlaneZone, Ring } from './types';
import { reprojectRing } from '../geo/projection';
import { ringCentroid } from '../geo/polygon';
import { add, degToRad, normalizeDeg360, radToDeg, scale, sub, type Vec2 } from '../geo/vec';

/** ローカル x 軸・y 軸の向き（単位ベクトル） */
export function buildingAxes(b: Pick<Building, 'rotationDeg'>): { ux: Vec2; uy: Vec2 } {
  const r = degToRad(b.rotationDeg);
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { ux: { x: c, y: s }, uy: { x: -s, y: c } };
}

/** ローカル座標 (lx, ly) の点を平面直角座標にする */
function localToWorld(b: Building, lx: number, ly: number): Vec2 {
  const { ux, uy } = buildingAxes(b);
  return add(b.center, add(scale(ux, lx), scale(uy, ly)));
}

/**
 * 建物の外形（反時計回り）。頂点 0 は背面の左端（ローカル (−w/2, −d/2)）で、
 * 辺 0 が背面、辺 1 が右、辺 2 が正面、辺 3 が左。
 */
export function buildingRing(b: Building): Ring {
  const hw = b.widthM / 2;
  const hd = b.depthM / 2;
  return [
    localToWorld(b, -hw, -hd),
    localToWorld(b, hw, -hd),
    localToWorld(b, hw, hd),
    localToWorld(b, -hw, hd),
  ];
}

/** 側面の外向きの法線（単位ベクトル） */
export function buildingSideNormal(b: Building, side: BuildingSide): Vec2 {
  const { ux, uy } = buildingAxes(b);
  switch (side) {
    case 'front':
      return uy;
    case 'back':
      return scale(uy, -1);
    case 'right':
      return ux;
    case 'left':
      return scale(ux, -1);
  }
}

/** 側面の中点 */
export function buildingSideMidpoint(b: Building, side: BuildingSide): Vec2 {
  const half = side === 'front' || side === 'back' ? b.depthM / 2 : b.widthM / 2;
  return add(b.center, scale(buildingSideNormal(b, side), half));
}

/** 建物の入口（entranceSide の辺の中点） */
export function buildingEntrancePoint(b: Building): Vec2 {
  return buildingSideMidpoint(b, b.entranceSide);
}

/** 正面（ローカル +y）が向き dir を向くときの rotationDeg（0〜360） */
export function rotationFacing(dir: Vec2): number {
  return normalizeDeg360(radToDeg(Math.atan2(dir.y, dir.x)) - 90);
}

/** 建物の面積 [m²] */
export function buildingAreaM2(b: Building): number {
  return b.widthM * b.depthM;
}

/**
 * 系番号を変えたとき、建物を地上の同じ位置・向きに保つ。
 * 4 隅を変換し、重心を新しい中心に、背面の辺（頂点 0 → 1）の向きを新しい回転角にする。
 * 幅と奥行きは設計の値なので変えない（系による縮尺の違いは 0.1% 未満）。
 */
export function reprojectBuilding(b: Building, from: PlaneZone, to: PlaneZone): Building {
  if (from === to) return { ...b, center: { ...b.center }, walkwayM: { ...b.walkwayM } };
  const ring = reprojectRing(buildingRing(b), from, to);
  const p0 = ring[0] as Vec2;
  const p1 = ring[1] as Vec2;
  const d = sub(p1, p0);
  return {
    ...b,
    walkwayM: { ...b.walkwayM },
    center: ringCentroid(ring),
    rotationDeg: normalizeDeg360(radToDeg(Math.atan2(d.y, d.x))),
  };
}

/** 辺 a → b の外向きの法線（反時計回りの外周のとき、進行方向の右側） */
function outwardNormal(a: Vec2, b: Vec2): Vec2 | null {
  const d = sub(b, a);
  const len = Math.hypot(d.x, d.y);
  if (!(len > 0)) return null;
  return { x: d.y / len, y: -d.x / len };
}

/**
 * 建物を新しく置くときの位置と向き。
 * 中心は敷地の重心。道路に接する辺があれば、最も長い道路の辺の外向き（道路の側）に正面を向ける。
 * 道路の辺がなければ正面は北（rotationDeg = 0）。外周は反時計回りとする。
 */
export function defaultBuildingPlacement(
  outer: Ring,
  roadEdges: readonly number[],
): { center: Vec2; rotationDeg: number } {
  const center = ringCentroid(outer);
  const n = outer.length;
  let best: { len: number; normal: Vec2 } | null = null;
  for (const i of roadEdges) {
    const a = outer[i];
    const b = outer[(i + 1) % n];
    if (!a || !b || i < 0 || i >= n) continue;
    const normal = outwardNormal(a, b);
    if (!normal) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!best || len > best.len) best = { len, normal };
  }
  return { center, rotationDeg: best ? rotationFacing(best.normal) : 0 };
}

/**
 * 建物＋歩行帯の外形（反時計回り）。歩行帯は面ごとの幅で外側へ広げる。
 * 角は直角（各面の歩行帯を延ばして交わる位置）。頂点 0 は背面の左端。
 */
export function walkwayRing(b: Building): Ring {
  const w = b.walkwayM;
  const x0 = -b.widthM / 2 - Math.max(0, w.left);
  const x1 = b.widthM / 2 + Math.max(0, w.right);
  const y0 = -b.depthM / 2 - Math.max(0, w.back);
  const y1 = b.depthM / 2 + Math.max(0, w.front);
  return [
    localToWorld(b, x0, y0),
    localToWorld(b, x1, y0),
    localToWorld(b, x1, y1),
    localToWorld(b, x0, y1),
  ];
}

/** 歩行帯がどの面にもない */
export function hasNoWalkway(b: Building): boolean {
  const w = b.walkwayM;
  return !(w.front > 0 || w.back > 0 || w.left > 0 || w.right > 0);
}

/**
 * 建物の幾何（純粋関数）。
 *
 * 建物の持ち方（設計書 T7、DECISIONS M7-B・M7-C）：
 *   - center（移動・回転の中心）と rotationDeg（東から反時計回り、ローカル x 軸の向き）と、
 *     ローカル座標の外形（shape）。外形は長方形（rect）か多角形（polygon）
 *   - 長方形の頂点 0 は (−w/2, −d/2)。辺 0 が −y 側、1 が +x 側、2 が +y 側、3 が −x 側
 *   - 入口は外形の辺 entrance.edgeIndex の上の点（t は辺の始点が 0、終点が 1）
 *   - 歩行帯の面：入口のある辺を正面とし、外向きの向きが正面と 45° 以内の辺は正面、135° 以上は背面、
 *     ほかは左右（建物の内側から正面を見たときの左・右）。長方形では、入口が辺 e にあるとき、
 *     辺 e が正面、e+1 が左、e+2 が背面、e+3 が右
 */

import { BUILDING_GEOMETRY } from '../config/building';
import type { Building, BuildingEntrance, BuildingSide, PerSide, PlaneZone, Ring } from './types';
import { reprojectRing } from '../geo/projection';
import {
  LocalFrame,
  ensureCCW,
  islandAreaM2,
  pointSegmentDistance,
  ringCentroid,
  signedArea,
  splitIslands,
  union,
} from '../geo/polygon';
import {
  add,
  cross,
  degToRad,
  distance,
  dot,
  normalizeDeg360,
  radToDeg,
  scale,
  sub,
  type Vec2,
} from '../geo/vec';

/** 長方形の外形（ローカル座標。頂点 0 は (−w/2, −d/2)、反時計回り） */
export function rectOutline(widthM: number, depthM: number): Ring {
  const hw = widthM / 2;
  const hd = depthM / 2;
  return [
    { x: -hw, y: -hd },
    { x: hw, y: -hd },
    { x: hw, y: hd },
    { x: -hw, y: hd },
  ];
}

/** 外形のローカル座標（反時計回り） */
export function buildingLocalRing(b: Pick<Building, 'shape'>): Ring {
  return b.shape.kind === 'rect' ? rectOutline(b.shape.widthM, b.shape.depthM) : b.shape.outline;
}

/** ローカル x 軸・y 軸の向き（単位ベクトル） */
export function buildingAxes(b: Pick<Building, 'rotationDeg'>): { ux: Vec2; uy: Vec2 } {
  const r = degToRad(b.rotationDeg);
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { ux: { x: c, y: s }, uy: { x: -s, y: c } };
}

/** ローカル座標の点を平面直角座標にする */
function localToWorld(b: Pick<Building, 'center' | 'rotationDeg'>, p: Vec2): Vec2 {
  const { ux, uy } = buildingAxes(b);
  return add(b.center, add(scale(ux, p.x), scale(uy, p.y)));
}

/** 平面直角座標の点をローカル座標にする */
function worldToLocal(b: Pick<Building, 'center' | 'rotationDeg'>, p: Vec2): Vec2 {
  const { ux, uy } = buildingAxes(b);
  const d = sub(p, b.center);
  return { x: dot(d, ux), y: dot(d, uy) };
}

/** 建物の外形（平面直角座標、反時計回り）。辺 i は頂点 i → 頂点 i+1 */
export function buildingRing(b: Building): Ring {
  return buildingLocalRing(b).map((p) => localToWorld(b, p));
}

/** 辺 a → b の外向きの法線（反時計回りの外周のとき、進行方向の右側）。長さ 0 なら null */
function outwardNormal(a: Vec2, b: Vec2): Vec2 | null {
  const d = sub(b, a);
  const len = Math.hypot(d.x, d.y);
  if (!(len > 0)) return null;
  return { x: d.y / len, y: -d.x / len };
}

/** 入口の辺の番号を外形の辺の数に収める */
function entranceEdge(ring: Ring, e: BuildingEntrance): number {
  const n = ring.length;
  return ((Math.trunc(e.edgeIndex) % n) + n) % n;
}

/** 建物の入口（外形の辺の上の点） */
export function buildingEntrancePoint(b: Building): Vec2 {
  const ring = buildingRing(b);
  const i = entranceEdge(ring, b.entrance);
  const a = ring[i] as Vec2;
  const c = ring[(i + 1) % ring.length] as Vec2;
  const t = Math.min(1, Math.max(0, b.entrance.t));
  return add(a, scale(sub(c, a), t));
}

/** 入口の辺の外向きの法線（単位ベクトル、平面直角座標） */
export function buildingEntranceNormal(b: Building): Vec2 {
  const ring = buildingRing(b);
  const i = entranceEdge(ring, b.entrance);
  return outwardNormal(ring[i] as Vec2, ring[(i + 1) % ring.length] as Vec2) ?? buildingAxes(b).uy;
}

/**
 * 外形の各辺の面（歩行帯の幅に使う。DECISIONS M7-B・M7-C）。
 * 入口のある辺を正面とし、外向きの向きの差で正面・背面・左右に分ける。回転によらない
 */
export function buildingEdgeSides(b: Pick<Building, 'shape' | 'entrance'>): BuildingSide[] {
  const ring = buildingLocalRing(b);
  const n = ring.length;
  const normals = ring.map((a, i) => outwardNormal(a, ring[(i + 1) % n] as Vec2));
  const nf = normals[entranceEdge(ring, b.entrance)] ?? null;
  const { frontMaxDeg, backMinDeg } = BUILDING_GEOMETRY;
  const eps = 1e-9;
  return normals.map((ni): BuildingSide => {
    if (!nf || !ni) return 'front';
    const diff = radToDeg(Math.atan2(cross(nf, ni), dot(nf, ni)));
    const ad = Math.abs(diff);
    if (ad <= frontMaxDeg + eps) return 'front';
    if (ad >= backMinDeg - eps) return 'back';
    // nf から反時計回り（左向き）に回った向きなら、正面を見て左
    return diff > 0 ? 'left' : 'right';
  });
}

/** 各辺の歩行帯の幅 [m]（負の値は 0） */
export function buildingEdgeWalkways(
  b: Pick<Building, 'shape' | 'entrance' | 'walkwayM'>,
): number[] {
  return buildingEdgeSides(b).map((s) => Math.max(0, b.walkwayM[s]));
}

/** 正面（ローカル +y）が向き dir を向くときの rotationDeg（0〜360） */
export function rotationFacing(dir: Vec2): number {
  return normalizeDeg360(radToDeg(Math.atan2(dir.y, dir.x)) - 90);
}

/** 入口の辺の外向きが向き dir を向くときの rotationDeg（0〜360） */
export function rotationFacingEntrance(b: Pick<Building, 'shape' | 'entrance'>, dir: Vec2): number {
  const ring = buildingLocalRing(b);
  const i = entranceEdge(ring, b.entrance);
  const n = outwardNormal(ring[i] as Vec2, ring[(i + 1) % ring.length] as Vec2) ?? { x: 0, y: 1 };
  return normalizeDeg360(radToDeg(Math.atan2(dir.y, dir.x) - Math.atan2(n.y, n.x)));
}

/** 建物の面積 [m²] */
export function buildingAreaM2(b: Building): number {
  return b.shape.kind === 'rect'
    ? b.shape.widthM * b.shape.depthM
    : Math.abs(signedArea(b.shape.outline));
}

/**
 * 系番号を変えたとき、建物を地上の同じ位置・向きに保つ。
 * 中心と、中心からローカル x 方向に 1m の点を変換し、新しい中心と回転角にする。
 * 外形は設計の値なので変えない（系による縮尺の違いは 0.1% 未満）。
 */
export function reprojectBuilding(b: Building, from: PlaneZone, to: PlaneZone): Building {
  const copy: Building = {
    ...b,
    center: { ...b.center },
    shape:
      b.shape.kind === 'rect'
        ? { ...b.shape }
        : { kind: 'polygon', outline: b.shape.outline.map((p) => ({ ...p })) },
    entrance: { ...b.entrance },
    walkwayM: { ...b.walkwayM },
  };
  if (from === to) return copy;
  const [c, px] = reprojectRing([b.center, localToWorld(b, { x: 1, y: 0 })], from, to) as [
    Vec2,
    Vec2,
  ];
  const d = sub(px, c);
  return { ...copy, center: c, rotationDeg: normalizeDeg360(radToDeg(Math.atan2(d.y, d.x))) };
}

/**
 * 建物を新しく置くときの位置と、正面（入口の辺）を向ける向き。
 * 中心は敷地の重心。道路に接する辺があれば、最も長い道路の辺の外向き（道路の側）。なければ null。
 * 外周は反時計回りとする。
 */
export function defaultBuildingPlacement(
  outer: Ring,
  roadEdges: readonly number[],
): { center: Vec2; facing: Vec2 | null } {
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
  return { center, facing: best ? best.normal : null };
}

/** 長方形の建物（入口は既定で辺 2 の中点） */
export function createRectBuilding(args: {
  center: Vec2;
  widthM: number;
  depthM: number;
  rotationDeg: number;
  walkwayM: PerSide<number>;
  entrance?: BuildingEntrance;
}): Building {
  return {
    center: { ...args.center },
    rotationDeg: args.rotationDeg,
    shape: { kind: 'rect', widthM: args.widthM, depthM: args.depthM },
    entrance: args.entrance ? { ...args.entrance } : { edgeIndex: 2, t: 0.5 },
    walkwayM: { ...args.walkwayM },
  };
}

/**
 * 平面直角座標の外形から多角形の建物を作る。中心は外形の重心、回転角は 0（外形の向きのまま）。
 * 入口は、指定がなければいちばん長い辺の中点
 */
export function createPolygonBuilding(
  worldRing: Ring,
  walkwayM: PerSide<number>,
  entrance?: BuildingEntrance,
): Building {
  const ring = ensureCCW(worldRing);
  const center = ringCentroid(ring);
  const outline = ring.map((p) => sub(p, center));
  let longest = 0;
  let best = -1;
  outline.forEach((a, i) => {
    const len = distance(a, outline[(i + 1) % outline.length] as Vec2);
    if (len > best) {
      best = len;
      longest = i;
    }
  });
  return {
    center,
    rotationDeg: 0,
    shape: { kind: 'polygon', outline },
    entrance: entrance ? { ...entrance } : { edgeIndex: longest, t: 0.5 },
    walkwayM: { ...walkwayM },
  };
}

/** 点 p にいちばん近い外形の上の点（入口を地図上で動かすときに使う） */
export function nearestOnBuildingOutline(b: Building, p: Vec2): BuildingEntrance {
  const ring = buildingRing(b);
  const n = ring.length;
  let best: { d: number; e: BuildingEntrance } = {
    d: Number.POSITIVE_INFINITY,
    e: { ...b.entrance },
  };
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const c = ring[(i + 1) % n] as Vec2;
    const ab = sub(c, a);
    const len2 = dot(ab, ab);
    if (!(len2 > 0)) continue;
    const t = Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2));
    const d = distance(p, add(a, scale(ab, t)));
    if (d < best.d) best = { d, e: { edgeIndex: i, t } };
  }
  return best.e;
}

/**
 * 建物＋歩行帯の外形（反時計回り）。歩行帯は辺ごとの幅で外へ広げる（DECISIONS M7-B）。
 *   - 長方形：各辺をその幅だけ外へ出した長方形（角は直角。M2 から同じ）
 *   - 多角形：各辺の帯と、凸の角のすき間の四角形（隣の辺の帯の外の縁を延ばして交わる点まで。
 *     角からの距離が幅の walkwayMiterLimit 倍を超える鋭い角は面取り）の和。建物に囲まれた空き地（穴）は
 *     建物＋歩行帯に含める
 */
export function walkwayRing(b: Building): Ring {
  const ws = buildingEdgeWalkways(b);
  if (b.shape.kind === 'rect') {
    const hw = b.shape.widthM / 2;
    const hd = b.shape.depthM / 2;
    const [w0, w1, w2, w3] = ws as [number, number, number, number];
    return [
      { x: -hw - w3, y: -hd - w0 },
      { x: hw + w1, y: -hd - w0 },
      { x: hw + w1, y: hd + w2 },
      { x: -hw - w3, y: hd + w2 },
    ].map((p) => localToWorld(b, p));
  }
  const ring = buildingRing(b);
  const n = ring.length;
  const pieces: Ring[] = [ring];
  const normals = ring.map((a, i) => outwardNormal(a, ring[(i + 1) % n] as Vec2));
  for (let i = 0; i < n; i++) {
    const a = ring[i] as Vec2;
    const c = ring[(i + 1) % n] as Vec2;
    const ni = normals[i];
    const w = ws[i] ?? 0;
    if (ni && w > 0) pieces.push([a, c, add(c, scale(ni, w)), add(a, scale(ni, w))]);
  }
  const limit = BUILDING_GEOMETRY.walkwayMiterLimit;
  for (let i = 0; i < n; i++) {
    // 頂点 i：辺 i−1 と辺 i の角
    const k = (i - 1 + n) % n;
    const v = ring[i] as Vec2;
    const n1 = normals[k];
    const n2 = normals[i];
    const w1 = ws[k] ?? 0;
    const w2 = ws[i] ?? 0;
    if (!n1 || !n2 || (w1 <= 0 && w2 <= 0)) continue;
    const d1 = { x: -n1.y, y: n1.x }; // 辺 i−1 の向き
    const d2 = { x: -n2.y, y: n2.x };
    const turn = cross(d1, d2);
    if (turn <= 1e-12) continue; // 凹の角・一直線は帯どうしが重なるので、すき間はできない
    const p1 = add(v, scale(n1, w1));
    const p2 = add(v, scale(n2, w2));
    // p1 + s·d1 と p2 + u·d2 の交点
    const s = cross(sub(p2, p1), d2) / turn;
    const m = add(p1, scale(d1, s));
    if (distance(m, v) <= limit * Math.max(w1, w2)) pieces.push([v, p1, m, p2]);
    else pieces.push([v, p1, p2]);
  }
  const frame = LocalFrame.fromRings([ring]);
  const islands = splitIslands(union(frame.ringsToPaths(pieces.map((r) => ensureCCW(r)))));
  const largest = islands.reduce<(typeof islands)[number] | null>(
    (best, is) => (!best || islandAreaM2(is) > islandAreaM2(best) ? is : best),
    null,
  );
  return largest ? dropNearlyCollinear(ensureCCW(frame.pathToRing(largest.outer))) : ring;
}

/**
 * mm に丸めたことでできる、ほぼ一直線の頂点（前後の頂点を結ぶ線からの距離が
 * BUILDING_GEOMETRY.collinearTolM 以下）を除く
 */
function dropNearlyCollinear(ring: Ring): Ring {
  const tol = BUILDING_GEOMETRY.collinearTolM;
  const out = [...ring];
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const prev = out[(i - 1 + out.length) % out.length] as Vec2;
      const next = out[(i + 1) % out.length] as Vec2;
      if (pointSegmentDistance(out[i] as Vec2, prev, next) <= tol) {
        out.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return out;
}

/** 歩行帯がどの面にもない */
export function hasNoWalkway(b: Building): boolean {
  const w = b.walkwayM;
  return !(w.front > 0 || w.back > 0 || w.left > 0 || w.right > 0);
}

/** 版 1 の保存ファイルの建物（長方形・入口の面・正面はローカル +y） */
export interface BuildingV1 {
  center: Vec2;
  widthM: number;
  depthM: number;
  rotationDeg: number;
  entranceSide: BuildingSide;
  walkwayM: PerSide<number>;
}

/** 長方形の辺の番号と、版 1 の面（正面はローカル +y） */
const V1_SIDE_OF_EDGE: readonly BuildingSide[] = ['back', 'right', 'front', 'left'];

/**
 * 版 1 の建物を今の形にする（DECISIONS M7-C）。形が変わらないよう、歩行帯の値を移す：
 * 入口が辺 e にあるとき、新しい正面 = 辺 e、左 = 辺 e+1、背面 = 辺 e+2、右 = 辺 e+3 の、版 1 での幅
 */
export function buildingFromV1(v1: BuildingV1): Building {
  const e = V1_SIDE_OF_EDGE.indexOf(v1.entranceSide);
  const old = (k: number): number => v1.walkwayM[V1_SIDE_OF_EDGE[(e + k) % 4] as BuildingSide];
  return createRectBuilding({
    center: v1.center,
    widthM: v1.widthM,
    depthM: v1.depthM,
    rotationDeg: v1.rotationDeg,
    walkwayM: { front: old(0), left: old(1), back: old(2), right: old(3) },
    entrance: { edgeIndex: e, t: 0.5 },
  });
}

/** 外形のローカル座標の y の範囲（回転のハンドルの位置に使う） */
export function buildingLocalYRange(b: Building): { minY: number; maxY: number } {
  const ys = buildingLocalRing(b).map((p) => p.y);
  return { minY: Math.min(...ys), maxY: Math.max(...ys) };
}

export { localToWorld as buildingLocalToWorld, worldToLocal as buildingWorldToLocal };

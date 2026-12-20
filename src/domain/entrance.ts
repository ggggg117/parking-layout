/**
 * 出入口の幾何（純粋関数）。
 *
 * 出入口は敷地の辺（道路に接する辺）の上にあり、t は辺の始点からの位置（0〜1）、
 * widthM は開口の幅。開口が辺からはみ出さないように、中心の位置を辺の内側に収める。
 * 角（交差点の側端・道路のまがりかど）までの長さは、道路に沿って測る。
 */

import type { Entrance, Ring } from './types';
import { add, cross, distance, dot, radToDeg, scale, sub, type Vec2 } from '../geo/vec';

/** 点 p を線分 ab に射影する。t は a からの位置（0〜1 に収める） */
export function projectOnSegment(
  p: Vec2,
  a: Vec2,
  b: Vec2,
): { t: number; point: Vec2; distanceM: number } {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const raw = len2 <= Number.EPSILON ? 0 : dot(sub(p, a), ab) / len2;
  const t = Math.min(1, Math.max(0, raw));
  const point = add(a, scale(ab, t));
  return { t, point, distanceM: distance(p, point) };
}

/** 辺 i の始点と終点 */
export function edgeEnds(ring: Ring, i: number): [Vec2, Vec2] | null {
  const n = ring.length;
  if (n < 2 || i < 0 || i >= n) return null;
  return [ring[i] as Vec2, ring[(i + 1) % n] as Vec2];
}

/**
 * 開口（幅 widthM）が長さ edgeLengthM の辺からはみ出さないように、中心の位置 t を収める。
 * 辺が開口より短い場合は辺の中央に置く。
 */
export function clampEntranceT(edgeLengthM: number, widthM: number, t: number): number {
  if (!(edgeLengthM > 0)) return 0.5;
  const half = Math.min(widthM, edgeLengthM) / 2;
  const lo = half / edgeLengthM;
  const hi = 1 - lo;
  if (lo >= hi) return 0.5;
  return Math.min(hi, Math.max(lo, t));
}

export interface EntranceGeometry {
  edgeIndex: number;
  edgeLengthM: number;
  /** 辺の向き（単位ベクトル） */
  dir: Vec2;
  /** 辺の内側に収めた中心の位置 */
  t: number;
  /** 実際の開口の幅（辺より広ければ辺の長さまで狭める） */
  widthM: number;
  /** 辺が設定の幅より短く、開口を狭めた */
  narrowed: boolean;
  /** 開口の両端と中心 */
  start: Vec2;
  end: Vec2;
  center: Vec2;
  /** 開口の端から、辺の始点・終点（敷地の角）までの距離 [m] */
  distToStartCornerM: number;
  distToEndCornerM: number;
}

/** 出入口の開口の位置。辺がなければ null */
export function entranceGeometry(ring: Ring, e: Entrance): EntranceGeometry | null {
  const ends = edgeEnds(ring, e.edgeIndex);
  if (!ends) return null;
  const [a, b] = ends;
  const L = distance(a, b);
  if (!(L > 0)) return null;
  const dir = scale(sub(b, a), 1 / L);
  const widthM = Math.min(e.widthM, L);
  const t = clampEntranceT(L, e.widthM, e.t);
  const c = t * L;
  const s = c - widthM / 2;
  const en = c + widthM / 2;
  return {
    edgeIndex: e.edgeIndex,
    edgeLengthM: L,
    dir,
    t,
    widthM,
    narrowed: e.widthM > L,
    start: add(a, scale(dir, s)),
    end: add(a, scale(dir, en)),
    center: add(a, scale(dir, c)),
    distToStartCornerM: Math.max(0, s),
    distToEndCornerM: Math.max(0, L - en),
  };
}

/**
 * 点 p を、指定した辺のうち最も近い辺に吸着させる（仕様 §8：出入口は道路に接する辺にだけスナップ）。
 * 候補の辺がなければ null。
 */
export function snapToEdges(
  ring: Ring,
  edges: readonly number[],
  p: Vec2,
): { edgeIndex: number; t: number; point: Vec2; distanceM: number } | null {
  let best: { edgeIndex: number; t: number; point: Vec2; distanceM: number } | null = null;
  for (const i of edges) {
    const ends = edgeEnds(ring, i);
    if (!ends) continue;
    const r = projectOnSegment(p, ends[0], ends[1]);
    if (!best || r.distanceM < best.distanceM) best = { edgeIndex: i, ...r };
  }
  return best;
}

/**
 * 点 p にいちばん近い道路の辺に出入口を置く位置（仕様 §8：出入口は道路の辺にだけスナップする）。
 * 開口が辺からはみ出さないように t を収める。道路の辺がなければ null。
 */
export function placeOnRoadEdge(
  ring: Ring,
  roadEdges: readonly number[],
  p: Vec2,
  widthM: number,
): { edgeIndex: number; t: number } | null {
  const s = snapToEdges(ring, roadEdges, p);
  if (!s) return null;
  const ends = edgeEnds(ring, s.edgeIndex);
  if (!ends) return null;
  return { edgeIndex: s.edgeIndex, t: clampEntranceT(distance(ends[0], ends[1]), widthM, s.t) };
}

/** 頂点 v での曲がりの角度 [°]（0 = 一直線、90 = 直角に曲がる） */
export function turnAngleDeg(ring: Ring, v: number): number {
  const n = ring.length;
  const prev = ring[(v - 1 + n) % n];
  const cur = ring[v];
  const next = ring[(v + 1) % n];
  if (!prev || !cur || !next) return 0;
  const a = sub(cur, prev);
  const b = sub(next, cur);
  return Math.abs(radToDeg(Math.atan2(cross(a, b), dot(a, b))));
}

/**
 * 出入口の判定に使う「角」の頂点（駐車場法施行令 第7条の「交差点の側端・道路のまがりかど」）。
 * - 道路の辺どうしが接する頂点（角地の角）。ただし、ほぼ一直線（曲がりが minTurnDeg 未満）の頂点は除く
 * - 手動で「交差点」の印を付けた頂点
 * 道路の辺が隣地との境界で終わる頂点は、印がなければ角としない。
 */
export function roadCornerVertices(
  ring: Ring,
  roadEdges: readonly number[],
  intersectionVertices: readonly number[],
  minTurnDeg: number,
): Set<number> {
  const n = ring.length;
  const road = new Set(roadEdges);
  const out = new Set<number>();
  for (let v = 0; v < n; v++) {
    const before = (v - 1 + n) % n; // 頂点 v で終わる辺
    if (road.has(before) && road.has(v) && turnAngleDeg(ring, v) >= minTurnDeg) out.add(v);
  }
  for (const v of intersectionVertices) if (v >= 0 && v < n) out.add(v);
  return out;
}

export interface CornerDistance {
  vertex: number;
  /** 開口の端から角まで、道路に沿って測った長さ [m] */
  distanceM: number;
}

/**
 * 出入口の開口の両端から、道路に沿っていちばん近い角までの長さ。
 * 開口の始点の側は辺を逆向きに、終点の側は順向きにたどる。道路の辺が続くあいだだけたどり、
 * 道路の辺が途切れたら（隣地との境界）、その向きには角がない（null）。
 */
export function entranceCornerDistances(
  ring: Ring,
  roadEdges: readonly number[],
  corners: ReadonlySet<number>,
  e: Entrance,
): { start: CornerDistance | null; end: CornerDistance | null } | null {
  const g = entranceGeometry(ring, e);
  if (!g) return null;
  const n = ring.length;
  const road = new Set(roadEdges);
  const edgeLen = (i: number): number => {
    const ends = edgeEnds(ring, i);
    return ends ? distance(ends[0], ends[1]) : 0;
  };

  let start: CornerDistance | null = null;
  let d = g.distToStartCornerM;
  let v = e.edgeIndex;
  for (let k = 0; k < n; k++) {
    if (corners.has(v)) {
      start = { vertex: v, distanceM: d };
      break;
    }
    const prev = (v - 1 + n) % n;
    if (!road.has(prev)) break;
    d += edgeLen(prev);
    v = prev;
  }

  let end: CornerDistance | null = null;
  d = g.distToEndCornerM;
  v = (e.edgeIndex + 1) % n;
  for (let k = 0; k < n; k++) {
    if (corners.has(v)) {
      end = { vertex: v, distanceM: d };
      break;
    }
    if (!road.has(v)) break;
    d += edgeLen(v);
    v = (v + 1) % n;
  }
  return { start, end };
}

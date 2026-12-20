/**
 * 辺の長さのラベルの位置（純粋関数）。出入口の番号の印と重ならないように、ラベルを辺に沿ってずらす。
 * 辺の上に収まる場所がなければ、敷地の外側へずらす。案を地図に表示しているとき（M5）は、区画と番号に
 * 重ならないように、いつも敷地の外側に置く（edgeLabelOutside）。頂点の内角のラベルも同じ（vertexLabelOutside）。
 *
 * ラベルと印の大きさは画面の px で決まるので、地図の縮尺（1 px あたりの m）で m に直して判定する。
 */

import { add, distance, dot, normalize, scale, sub, type Vec2 } from '../geo/vec';
import { UI } from '../config/ui';

/** 辺の上の区間 [m]（辺の始点からの距離） */
export type EdgeSpan = readonly [number, number];

export interface EdgeLabelBox {
  /** ラベルの幅・高さ [px] */
  widthPx: number;
  heightPx: number;
}

/** ラベルの文字列から、おおよその大きさ [px] */
export function edgeLabelBox(text: string): EdgeLabelBox {
  return {
    widthPx: text.length * UI.edgeLabelCharPx + UI.edgeLabelPadPx,
    heightPx: UI.edgeLabelHeightPx,
  };
}

/** 緯度 latDeg・ズーム zoom での、地図の 1 px あたりの長さ [m]（MapLibre の 512px のタイル） */
export function metersPerPixel(latDeg: number, zoom: number): number {
  return (40075016.686 * Math.cos((latDeg * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/**
 * 辺 a → b のラベルの中心。
 * @param openings 辺の上の出入口の開口 [m]。印（半径 UI.entranceMarkerRadiusPx）は開口の中央にある
 * @param outward 敷地の外向きの単位法線
 * @param mPerPx 地図の 1 px あたりの長さ [m]
 */
export function edgeLabelPoint(
  a: Vec2,
  b: Vec2,
  openings: readonly EdgeSpan[],
  box: EdgeLabelBox,
  outward: Vec2,
  mPerPx: number,
): Vec2 {
  const len = distance(a, b);
  const mid = add(a, scale(sub(b, a), 0.5));
  if (openings.length === 0 || !(len > 0) || !(mPerPx > 0)) return mid;
  const u = normalize(sub(b, a));
  const { halfAlong, halfPerp } = halfExtents(u, box, mPerPx);
  const reach = (UI.entranceMarkerRadiusPx + UI.labelGapPx) * mPerPx;
  const blocked = openings.map(([s0, s1]): EdgeSpan => {
    const c = (s0 + s1) / 2;
    const h = Math.max((s1 - s0) / 2, reach);
    return [c - h, c + h];
  });
  const free = (s: number): boolean =>
    s - halfAlong >= 0 &&
    s + halfAlong <= len &&
    blocked.every(([l, r]) => s + halfAlong <= l || s - halfAlong >= r);
  const m = len / 2;
  const cands = [m, ...blocked.flatMap(([l, r]) => [l - halfAlong, r + halfAlong])];
  let best: number | null = null;
  for (const s of cands) {
    if (!free(s)) continue;
    if (best === null || Math.abs(s - m) < Math.abs(best - m)) best = s;
  }
  if (best !== null) return add(a, scale(u, best));
  // 辺の上に収まらない：敷地の外側へ、印に重ならない距離だけずらす
  return add(mid, scale(outward, reach + halfPerp));
}

/**
 * 画面では、ラベルは水平な長方形。単位ベクトル u の辺の向きへの半分の長さと、法線の向きへの半分の長さ [m]
 */
function halfExtents(
  u: Vec2,
  box: EdgeLabelBox,
  mPerPx: number,
): { halfAlong: number; halfPerp: number } {
  return {
    halfAlong: ((box.widthPx / 2) * Math.abs(u.x) + (box.heightPx / 2) * Math.abs(u.y)) * mPerPx,
    halfPerp: ((box.widthPx / 2) * Math.abs(u.y) + (box.heightPx / 2) * Math.abs(u.x)) * mPerPx,
  };
}

/**
 * 辺 a → b のラベルの中心を、辺の中点から敷地の外側へずらした位置（案の区画と番号に重ならないように）。
 * 辺に出入口があれば、その番号の印（辺の上）にも重ならない距離だけ離す
 */
export function edgeLabelOutside(
  a: Vec2,
  b: Vec2,
  openings: readonly EdgeSpan[],
  box: EdgeLabelBox,
  outward: Vec2,
  mPerPx: number,
): Vec2 {
  const mid = add(a, scale(sub(b, a), 0.5));
  if (!(distance(a, b) > 0) || !(mPerPx > 0)) return mid;
  const { halfPerp } = halfExtents(normalize(sub(b, a)), box, mPerPx);
  const gapPx = (openings.length > 0 ? UI.entranceMarkerRadiusPx : 0) + UI.labelGapPx;
  return add(mid, scale(outward, gapPx * mPerPx + halfPerp));
}

/** 頂点の内角のラベルの文字列から、おおよその大きさ [px] */
export function angleLabelBox(text: string): EdgeLabelBox {
  return {
    widthPx: text.length * UI.angleLabelCharPx + UI.angleLabelPadPx,
    heightPx: UI.angleLabelHeightPx,
  };
}

/**
 * 頂点 v の内角のラベルの中心を、敷地の外側（隣り合う 2 辺の外向きの法線の和の向き）へずらした位置。
 * 案を地図に表示しているとき、ラベルが隅の区画と番号に重ならないように使う
 */
export function vertexLabelOutside(
  prev: Vec2,
  v: Vec2,
  next: Vec2,
  ccw: boolean,
  box: EdgeLabelBox,
  mPerPx: number,
): Vec2 {
  if (!(mPerPx > 0) || distance(prev, v) <= 0 || distance(v, next) <= 0) return v;
  const n = add(outwardNormal(prev, v, ccw), outwardNormal(v, next, ccw));
  // 2 辺がほぼ一直線に折り返すときは、和がほぼ 0：辺の外向きの法線を使う
  const d = Math.hypot(n.x, n.y) > 1e-9 ? normalize(n) : outwardNormal(prev, v, ccw);
  const half = (box.widthPx / 2) * Math.abs(d.x) + (box.heightPx / 2) * Math.abs(d.y);
  return add(v, scale(d, (half + UI.labelGapPx) * mPerPx));
}

/** 辺 a → b の外向きの単位法線（ring の向き ccw が true なら反時計回り） */
export function outwardNormal(a: Vec2, b: Vec2, ccw: boolean): Vec2 {
  const d = normalize(sub(b, a));
  return ccw ? { x: d.y, y: -d.x } : { x: -d.y, y: d.x };
}

/** 点 p の、辺 a → b に沿った位置 [m] */
export function alongEdge(a: Vec2, b: Vec2, p: Vec2): number {
  return dot(sub(p, a), normalize(sub(b, a)));
}

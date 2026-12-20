/**
 * 辺の長さのラベルの位置（純粋関数）。出入口の番号の印と重ならないように、ラベルを辺に沿ってずらす。
 * 辺の上に収まる場所がなければ、敷地の外側へずらす。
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
  // 画面では、ラベルは水平な長方形。辺の向きへの半分の長さと、法線の向きへの半分の長さ
  const halfAlong =
    ((box.widthPx / 2) * Math.abs(u.x) + (box.heightPx / 2) * Math.abs(u.y)) * mPerPx;
  const halfPerp =
    ((box.widthPx / 2) * Math.abs(u.y) + (box.heightPx / 2) * Math.abs(u.x)) * mPerPx;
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

/** 辺 a → b の外向きの単位法線（ring の向き ccw が true なら反時計回り） */
export function outwardNormal(a: Vec2, b: Vec2, ccw: boolean): Vec2 {
  const d = normalize(sub(b, a));
  return ccw ? { x: d.y, y: -d.x } : { x: -d.y, y: d.x };
}

/** 点 p の、辺 a → b に沿った位置 [m] */
export function alongEdge(a: Vec2, b: Vec2, p: Vec2): number {
  return dot(sub(p, a), normalize(sub(b, a)));
}

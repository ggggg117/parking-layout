/**
 * 独自の座標の図面の位置合わせ（設計書 M7 §6、DECISIONS M7-H・M7-3）。純粋関数。
 *
 * 取り込む図形（plan.placed：系の平面直角座標に、外接矩形の中心を基準の点に合わせて置いたもの）を、
 * 回転と移動だけで動かす（縮尺は変えない。図面の寸法を正とする）。
 *
 *   位置合わせ後の点 = pivot + offset + R(rotationDeg) · (点 − pivot)
 *
 * pivot は図形の外接矩形の中心。回転角を変えても pivot + offset（図形の中心）は動かない。
 */

import { IMPORT } from '../config/import';
import type { PlaneZone, Ring } from '../domain/types';
import { toLngLat, toPlane } from '../geo/projection';
import { EPS_M, add, distance, length, radToDeg, rotate, sub, type Vec2 } from '../geo/vec';

export interface AlignTransform {
  /** 回転の中心（位置合わせ前の座標） */
  pivot: Vec2;
  /** 東から反時計回りの回転角 [deg]、(−180, 180] */
  rotationDeg: number;
  /** 移動量 [m] */
  offset: Vec2;
}

/** 角度を (−180, 180] にする */
export function normalizeDeg180(deg: number): number {
  let r = deg % 360;
  if (r <= -180) r += 360;
  if (r > 180) r -= 360;
  return r;
}

export function identityAlign(pivot: Vec2): AlignTransform {
  return { pivot, rotationDeg: 0, offset: { x: 0, y: 0 } };
}

export function alignPoint(p: Vec2, a: AlignTransform): Vec2 {
  return add(add(a.pivot, a.offset), rotate(sub(p, a.pivot), a.rotationDeg));
}

/** 回転と移動だけなので、辺の長さ・面積・向き（反時計回り）は変わらない */
export function alignRing(ring: Ring, a: AlignTransform): Ring {
  return ring.map((p) => alignPoint(p, a));
}

/** 図形の中心（pivot の行き先） */
export function alignCenter(a: AlignTransform): Vec2 {
  return add(a.pivot, a.offset);
}

export function moveAlign(a: AlignTransform, d: Vec2): AlignTransform {
  return { ...a, offset: add(a.offset, d) };
}

/** 回転角を変える（図形の中心は動かさない） */
export function withRotation(a: AlignTransform, deg: number): AlignTransform {
  return { ...a, rotationDeg: normalizeDeg180(deg) };
}

/** 位置合わせ前の点 d が m に来るように移動量を決める（回転角はそのまま） */
export function pinPoint(a: AlignTransform, d: Vec2, m: Vec2): AlignTransform {
  const turned = rotate(sub(d, a.pivot), a.rotationDeg);
  return { ...a, offset: sub(sub(m, a.pivot), turned) };
}

export interface TwoPointResult {
  transform: AlignTransform;
  /** 地図上の 2 点の距離 ÷ 図面の 2 点の距離（1 なら一致。縮尺は変えずに知らせるだけ） */
  ratio: number;
}

/**
 * 2 点合わせ：図面の点 d1・d2（位置合わせ前の座標）を、地図の点 m1・m2 に合わせる。
 * d1 を m1 に重ね、d1 → d2 の向きを m1 → m2 の向きにそろえる。縮尺は変えない（M7-H）。
 * 2 点が近すぎて向きが決まらなければ null
 */
export function twoPointAlign(
  a: AlignTransform,
  d1: Vec2,
  d2: Vec2,
  m1: Vec2,
  m2: Vec2,
): TwoPointResult | null {
  const dv = sub(d2, d1);
  const mv = sub(m2, m1);
  const dl = length(dv);
  const ml = length(mv);
  if (dl < EPS_M || ml < EPS_M) return null;
  const deg = radToDeg(Math.atan2(mv.y, mv.x) - Math.atan2(dv.y, dv.x));
  const transform = pinPoint(withRotation(a, deg), d1, m1);
  return { transform, ratio: ml / dl };
}

/** 2 点合わせの距離の比が、単位か縮尺が違う可能性があるほど 1 から離れているか（M7-H） */
export function scaleMismatch(ratio: number): boolean {
  return Math.abs(ratio - 1) > IMPORT.alignScaleWarnRatio;
}

/** 回転のハンドルの、図形の中心からの距離 [m]：いちばん遠い頂点より少し外 */
export function handleRadius(points: readonly Vec2[], pivot: Vec2): number {
  let r = 0;
  for (const p of points) r = Math.max(r, distance(p, pivot));
  return r + Math.max(r * IMPORT.alignHandleGapRatio, IMPORT.alignHandleMinGapM);
}

/** 回転のハンドルの位置：回転角 0 のとき、図形の中心の北（+y） */
export function handlePosition(a: AlignTransform, radiusM: number): Vec2 {
  return add(alignCenter(a), rotate({ x: 0, y: radiusM }, a.rotationDeg));
}

/** ハンドルを target まで回したときの回転角 */
export function rotationTowards(a: AlignTransform, target: Vec2): number {
  const v = sub(target, alignCenter(a));
  if (length(v) < EPS_M) return a.rotationDeg;
  return normalizeDeg180(radToDeg(Math.atan2(v.y, v.x)) - 90);
}

/** candidates のうち p にいちばん近い点（maxDist より遠ければ null） */
export function nearestPoint(
  candidates: readonly Vec2[],
  p: Vec2,
  maxDist: number,
): { index: number; point: Vec2 } | null {
  let best: { index: number; point: Vec2 } | null = null;
  let bestD = maxDist;
  candidates.forEach((c, index) => {
    const d = distance(c, p);
    if (d <= bestD) {
      bestD = d;
      best = { index, point: c };
    }
  });
  return best;
}

/**
 * 系 from で決めた位置合わせを、系 to の座標で同じ場所・同じ向きに置き直す（形は変えない）。
 * 図形の中心の経緯度を合わせ、向きは中心から図形の x 軸の向きに alignRezoneProbeM 進んだ点で合わせる。
 * 系 to の座標でも辺の長さ・面積は図面のまま（各頂点を換算すると、系の違いで長さがわずかに変わるため）
 */
export function rezoneAlign(a: AlignTransform, from: PlaneZone, to: PlaneZone): AlignTransform {
  if (from === to) return a;
  const c0 = alignCenter(a);
  const q0 = add(c0, rotate({ x: IMPORT.alignRezoneProbeM, y: 0 }, a.rotationDeg));
  const c1 = toPlane(toLngLat(c0, from), to);
  const q1 = toPlane(toLngLat(q0, from), to);
  const deg = radToDeg(Math.atan2(q1.y - c1.y, q1.x - c1.x));
  return { pivot: a.pivot, rotationDeg: normalizeDeg180(deg), offset: sub(c1, a.pivot) };
}

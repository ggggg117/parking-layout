/**
 * 敷地（作図中を含む）の辺の長さ・方位角・内角・面積。UI の表示用の純粋関数。
 *
 * 長さと面積は平面直角座標上の値（縮尺係数を含む。原点付近で 0.9999 倍）。
 */

import type { Ring } from '../domain/types';
import {
  edgeBearingsDeg,
  edgeLengths,
  interiorAnglesDeg,
  isSimpleRing,
  ringCentroid,
  signedArea,
} from './polygon';
import { EPS_M, distance, type Vec2 } from './vec';

export interface EdgeInfo {
  index: number;
  from: Vec2;
  to: Vec2;
  mid: Vec2;
  lengthM: number;
  /** 北から時計回り [deg] */
  bearingDeg: number;
}

export interface SiteMetricsResult {
  vertices: Ring;
  edges: EdgeInfo[];
  /** 頂点ごとの内角 [deg]。3 頂点未満なら空 */
  interiorAnglesDeg: number[];
  areaM2: number;
  perimeterM: number;
  centroid: Vec2 | null;
  isSimple: boolean;
}

/** 連続する重複頂点（1mm 以内）と、最後の閉じ頂点を取り除く */
export function cleanRing(ring: Ring): Ring {
  const out: Ring = [];
  for (const v of ring) {
    const last = out[out.length - 1];
    if (!last || distance(last, v) > EPS_M) out.push(v);
  }
  while (out.length > 1 && distance(out[0] as Vec2, out[out.length - 1] as Vec2) <= EPS_M) {
    out.pop();
  }
  return out;
}

/**
 * closed = true なら最後の頂点から最初の頂点への辺も含める（作図完了後）。
 * false なら開いた折れ線として扱い、面積と内角は閉じたものとして計算する（作図中の目安）。
 */
export function siteMetrics(ringIn: Ring, closed = true): SiteMetricsResult {
  const ring = cleanRing(ringIn);
  const n = ring.length;
  const lengths = edgeLengths(ring);
  const bearings = edgeBearingsDeg(ring);
  const edgeCount = closed ? n : Math.max(0, n - 1);
  const edges: EdgeInfo[] = [];
  for (let i = 0; i < edgeCount && n >= 2; i++) {
    const from = ring[i] as Vec2;
    const to = ring[(i + 1) % n] as Vec2;
    edges.push({
      index: i,
      from,
      to,
      mid: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
      lengthM: lengths[i] as number,
      bearingDeg: bearings[i] as number,
    });
  }
  const polygonLike = n >= 3;
  return {
    vertices: ring,
    edges,
    interiorAnglesDeg: polygonLike ? interiorAnglesDeg(ring) : [],
    areaM2: polygonLike ? Math.abs(signedArea(ring)) : 0,
    perimeterM: edges.reduce((s, e) => s + e.lengthM, 0),
    centroid: n > 0 ? ringCentroid(ring) : null,
    isSimple: polygonLike ? isSimpleRing(ring) : false,
  };
}

/** 長さ・方位角の列から頂点列を作る（数値での作図）。最後の頂点から最初の頂点へは自動で閉じる */
export function ringFromLegs(
  start: Vec2,
  legs: ReadonlyArray<{ lengthM: number; bearingDeg: number }>,
): Ring {
  const ring: Ring = [{ ...start }];
  let cur = start;
  for (const leg of legs) {
    const r = (leg.bearingDeg * Math.PI) / 180;
    cur = { x: cur.x + leg.lengthM * Math.sin(r), y: cur.y + leg.lengthM * Math.cos(r) };
    ring.push(cur);
  }
  return cleanRing(ring);
}

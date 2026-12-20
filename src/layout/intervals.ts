/**
 * 帯の中で区画・車路を置ける x 区間（設計書 §5.6 の freeIntervals）。純粋関数。
 *
 * 列の座標系（x が車路の向き）で、y の帯 [ya, yb] を考える。角度付きの列は、区画の平行四辺形が
 * 長方形になるように x' = x − slope·(y − yFront) とせん断変換した座標で扱う。
 *
 *   「x' の区間 [l, r] が自由」⇔ せん断した長方形 [l, r] × [ya, yb] が領域の内側にある
 *
 * 長方形は縦の線分の集まりなので、自由な x' は「縦の線分 {x'} × [ya, yb] が領域の内側にある x'」。
 * 領域の境界が帯（の内部）を横切る x' の範囲を除き、残りの隙間ごとに 1 点で内外を判定して求める。
 * clipper を使わず、浮動小数点のまま計算する（mm への丸めがない）。
 *
 * 許容誤差：帯の上下の端から EPS_M（1mm）以内に入り込む境界は無視する（仕様 7.3 の許容誤差 1mm）。
 * 台数を数えるときも 1mm の不足までは許す（clipper で配置可能領域の座標が mm に丸められるため）。
 * この許容は配置可能領域の境界に対してだけ使い、障害物（横断車路）には使わない：障害物の範囲は
 * 両側に OBSTACLE_PAD_M（0.5mm）だけ広げて取り除く。区画を中央にそろえると不足分は両端に半分ずつ
 * （最大 0.5mm）はみ出すので、広げた分と相殺され、区画が障害物に食い込むことはない。
 */

import type { PolygonM, Ring } from '../domain/types';
import { pointInPolygon } from '../geo/polygon';
import { EPS_M } from '../geo/vec';

/** 障害物の x 範囲を両側に広げる量 [m]（台数の許容誤差 EPS_M の半分） */
export const OBSTACLE_PAD_M = EPS_M / 2;

/** 閉区間 [l, r]（l < r） */
export type Interval = readonly [number, number];

export interface Band {
  ya: number;
  yb: number;
  /** せん断の傾き dx/dy（0 なら長方形） */
  slope: number;
  /** せん断の基準の y（この y で x' = x） */
  yFront: number;
}

function forEachEdge(
  rings: readonly Ring[],
  fn: (ax: number, ay: number, bx: number, by: number) => void,
): void {
  for (const r of rings) {
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[i] as { x: number; y: number };
      const b = r[(i + 1) % n] as { x: number; y: number };
      fn(a.x, a.y, b.x, b.y);
    }
  }
}

/**
 * 線分 a→b が帯の内部（上下の端から EPS_M より内側の (lo, hi)）に入るとき、
 * 帯 [ya, yb] に切り取った部分の、せん断後の x' の範囲。入らなければ null。
 * 入るかどうかは (lo, hi) で判定し、範囲は [ya, yb] で切り取る（せん断で誤差が広がらないように）。
 */
function clippedRange(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  lo: number,
  hi: number,
  band: Band,
): Interval | null {
  if ((ay <= lo && by <= lo) || (ay >= hi && by >= hi)) return null;
  const s = band.slope;
  const yf = band.yFront;
  const xp = (x: number, y: number): number => x - s * (y - yf);
  const dy = by - ay;
  if (Math.abs(dy) < 1e-12) {
    // 水平な辺：帯の内部にあるときだけ（上の判定で端の上にある場合は除かれている）
    const p = xp(ax, ay);
    const q = xp(bx, by);
    return p < q ? [p, q] : [q, p];
  }
  let t0 = (band.ya - ay) / dy;
  let t1 = (band.yb - ay) / dy;
  if (t0 > t1) [t0, t1] = [t1, t0];
  t0 = Math.max(0, t0);
  t1 = Math.min(1, t1);
  if (t0 >= t1) return null;
  const x0 = ax + (bx - ax) * t0;
  const y0 = ay + dy * t0;
  const x1 = ax + (bx - ax) * t1;
  const y1 = ay + dy * t1;
  const p = xp(x0, y0);
  const q = xp(x1, y1);
  return p < q ? [p, q] : [q, p];
}

/** 区間の和を、左から順に重なりをまとめて返す */
export function mergeIntervals(ranges: readonly Interval[]): Interval[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [l, r] of sorted) {
    const last = out[out.length - 1];
    if (last && l <= last[1]) {
      if (r > last[1]) last[1] = r;
    } else {
      out.push([l, r]);
    }
  }
  return out;
}

/** 2 つの区間の列（どちらも左から順で重なりなし）の共通部分 */
export function intersectIntervals(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const p = a[i] as Interval;
    const q = b[j] as Interval;
    const l = Math.max(p[0], q[0]);
    const r = Math.min(p[1], q[1]);
    if (r - l > EPS_M) out.push([l, r]);
    if (p[1] < q[1]) i++;
    else j++;
  }
  return out;
}

/** 区間の列 a から、区間の列 cut（重なりがあってもよい）を取り除く */
export function subtractIntervals(a: readonly Interval[], cut: readonly Interval[]): Interval[] {
  if (cut.length === 0) return [...a];
  const c = mergeIntervals(cut);
  const out: Interval[] = [];
  for (const [l0, r0] of a) {
    let l = l0;
    for (const [cl, cr] of c) {
      if (cr <= l) continue;
      if (cl >= r0) break;
      if (cl - l > EPS_M) out.push([l, cl]);
      l = Math.max(l, cr);
      if (l >= r0) break;
    }
    if (r0 - l > EPS_M) out.push([l, r0]);
  }
  return out;
}

/**
 * 領域 polys（島。穴を含む）の中で、せん断した帯の長方形を置ける x' の区間（左から順）。
 *
 * @param obstacles 区間から取り除く凸多角形（横断車路の帯など）。凸であること
 */
export function freeIntervals(
  polys: readonly PolygonM[],
  band: Band,
  obstacles: readonly Ring[] = [],
): Interval[] {
  const lo = band.ya + EPS_M;
  const hi = band.yb - EPS_M;
  if (hi <= lo) return [];

  const blocked: Interval[] = [];
  for (const poly of polys) {
    forEachEdge([poly.outer, ...poly.holes], (ax, ay, bx, by) => {
      const r = clippedRange(ax, ay, bx, by, lo, hi, band);
      if (r) blocked.push(r);
    });
  }
  const merged = mergeIntervals(blocked);

  // 境界が横切らない隙間は、縦の線分が丸ごと内側か外側。中点で判定する
  const ym = (band.ya + band.yb) / 2;
  const inside = (xPrime: number): boolean => {
    const p = { x: xPrime + band.slope * (ym - band.yFront), y: ym };
    return polys.some((poly) => pointInPolygon(p, poly));
  };
  let free: Interval[] = [];
  for (let i = 0; i + 1 < merged.length; i++) {
    const l = (merged[i] as Interval)[1];
    const r = (merged[i + 1] as Interval)[0];
    if (r - l > EPS_M && inside((l + r) / 2)) free.push([l, r]);
  }

  if (obstacles.length > 0) {
    const cut: Interval[] = [];
    for (const ob of obstacles) {
      let mn = Number.POSITIVE_INFINITY;
      let mx = Number.NEGATIVE_INFINITY;
      forEachEdge([ob], (ax, ay, bx, by) => {
        const r = clippedRange(ax, ay, bx, by, lo, hi, band);
        if (r) {
          if (r[0] < mn) mn = r[0];
          if (r[1] > mx) mx = r[1];
        }
      });
      if (mx > mn) cut.push([mn - OBSTACLE_PAD_M, mx + OBSTACLE_PAD_M]);
    }
    free = subtractIntervals(free, cut);
  }
  return free;
}

/** 区間に、幅 P の区画を何台置けるか（許容誤差 1mm） */
export function countInInterval(iv: Interval, P: number): number {
  return Math.max(0, Math.floor((iv[1] - iv[0] + EPS_M) / P));
}

export function countInIntervals(ivs: readonly Interval[], P: number): number {
  let n = 0;
  for (const iv of ivs) n += countInInterval(iv, P);
  return n;
}

/** 区間に区画を P 間隔で置くときの、各区画の左端（余りは両端に均等に分ける） */
export function placeInInterval(iv: Interval, P: number): number[] {
  const n = countInInterval(iv, P);
  const x0 = iv[0] + (iv[1] - iv[0] - n * P) / 2;
  return Array.from({ length: n }, (_, i) => x0 + i * P);
}

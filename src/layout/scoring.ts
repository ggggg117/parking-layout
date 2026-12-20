/**
 * 評価関数と上位 3 案の選び方（仕様 7.7、設計書 §5.9、DECISIONS Q6）。純粋関数。
 *
 *   scoreVector = [総台数, −行き止まりの数, −加重和]
 *   1・2 番目は厳密に（整数で）比べ、3 番目は浮動小数点の誤差を許して比べる。
 */

import type { ScoringWeights } from '../config/scoring';
import { axisAngleDiffDeg } from '../geo/vec';

export interface Secondary {
  /** 区画から建物入口までの平均歩行距離 [m] */
  meanWalkM: number;
  /** 建物の正面側に面した区画の割合（0〜1） */
  frontRatio: number;
  /** 列ごとの台数の変動係数 */
  rowCv: number;
  /** 車いす使用者用区画から入口までの経路が車路を横切る回数の平均 */
  accessibleCrossings: number;
}

/** 3〜6 番目の基準の正規化した加重和（小さいほど良い） */
export function weightedSecondary(s: Secondary, siteAreaM2: number, w: ScoringWeights): number {
  const ref = Math.sqrt(Math.max(siteAreaM2, 1));
  return (
    w.walk * (s.meanWalkM / ref) +
    w.front * (1 - s.frontRatio) +
    w.rowCv * s.rowCv +
    w.accessibleCrossings * s.accessibleCrossings
  );
}

export function scoreVector(total: number, deadEnds: number, weighted: number): number[] {
  return [total, -deadEnds, -weighted];
}

/** 加重和の比較の許容誤差 */
const SCORE_EPS = 1e-9;

/** a が b より良ければ負、悪ければ正、同じなら 0（並べ替えに使う） */
export function compareScore(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    const eps = i < 2 ? 0 : SCORE_EPS;
    if (x > y + eps) return -1;
    if (x < y - eps) return 1;
  }
  return 0;
}

/** 列ごとの台数の変動係数（列が 2 本未満なら 0） */
export function coefficientOfVariation(counts: readonly number[]): number {
  const xs = counts.filter((c) => c > 0);
  if (xs.length < 2) return 0;
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  const v = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length;
  return Math.sqrt(v) / mean;
}

/**
 * 良い順に並んだ案から、軸の角度が互いに minDiffDeg 以上違うものを上から count 件選ぶ（7.7）。
 * 足りなければ見つかった分だけ返す（設計書 R16）。
 */
export function selectDiverse<T extends { axisDeg: number }>(
  sorted: readonly T[],
  count: number,
  minDiffDeg: number,
): T[] {
  const out: T[] = [];
  for (const r of sorted) {
    if (out.length >= count) break;
    if (out.every((p) => axisAngleDiffDeg(p.axisDeg, r.axisDeg) >= minDiffDeg - 1e-9)) out.push(r);
  }
  return out;
}

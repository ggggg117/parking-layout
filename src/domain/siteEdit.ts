/**
 * 敷地の頂点列が変わったときに、辺と頂点を参照しているもの（道路に接する辺、出入口、
 * 「交差点」の印）を付け替える（純粋関数）。
 *
 * 対応できる変化は、頂点を動かす（頂点数が同じ）、頂点を 1 つ追加する、頂点を 1 つ削除する、の 3 つ。
 * 地図上の編集（Terra Draw）とパネルの編集は、どれも 1 回にこのどれか 1 つしか起こさない。
 * それ以外の変化（描き直しなど）は対応が取れないので null を返し、呼び出し側で参照を消す。
 *
 * 出入口は、地上の位置をできるだけ保つ：元の辺の上の位置を、新しい辺に射影し直す。
 */

import type { Entrance, Ring } from './types';
import { edgeEnds, projectOnSegment } from './entrance';
import { add, distance, scale, sub, EPS_M, type Vec2 } from '../geo/vec';

/** 新しい辺 j が、元のどの辺（複数なら統合された）から来たか */
export type EdgeSources = number[][];

function same(a: Vec2 | undefined, b: Vec2 | undefined): boolean {
  return !!a && !!b && distance(a, b) <= EPS_M;
}

/**
 * 新しい頂点 j が元のどの頂点か（追加された頂点は −1）。対応が取れなければ null。
 */
export function vertexCorrespondence(oldRing: Ring, newRing: Ring): number[] | null {
  const n = oldRing.length;
  const N = newRing.length;
  if (N === n) return newRing.map((_, j) => j);
  if (N === n + 1) {
    // 最初に一致しなくなった位置 k に頂点が追加された
    let k = 0;
    while (k < n && same(newRing[k], oldRing[k])) k++;
    for (let j = k; j < n; j++) if (!same(newRing[j + 1], oldRing[j])) return null;
    return newRing.map((_, j) => (j < k ? j : j === k ? -1 : j - 1));
  }
  if (N === n - 1) {
    // 元の頂点 k が削除された
    let k = 0;
    while (k < N && same(newRing[k], oldRing[k])) k++;
    for (let j = k; j < N; j++) if (!same(newRing[j], oldRing[j + 1])) return null;
    return newRing.map((_, j) => (j < k ? j : j + 1));
  }
  return null;
}

/** 新しい辺ごとの、元の辺。対応が取れなければ null */
export function edgeSources(oldRing: Ring, newRing: Ring): EdgeSources | null {
  const m = vertexCorrespondence(oldRing, newRing);
  if (!m) return null;
  const n = oldRing.length;
  const N = newRing.length;
  const out: EdgeSources = [];
  for (let j = 0; j < N; j++) {
    const a = m[j] as number;
    const b = m[(j + 1) % N] as number;
    if (a >= 0 && b >= 0) {
      if (b === (a + 1) % n) out.push([a]);
      else if (b === (a + 2) % n)
        out.push([a, (a + 1) % n]); // 頂点 a+1 が削除され、2 辺が 1 辺に
      else return null;
    } else if (a >= 0) {
      out.push([a]); // 追加された頂点で分かれた辺の前半
    } else if (b >= 0) {
      out.push([(b - 1 + n) % n]); // 後半
    } else {
      return null;
    }
  }
  return out;
}

export interface RemapResult {
  roadEdges: number[];
  /** 「交差点」の印。追加された頂点には付けず、削除された頂点の印は消える */
  intersectionVertices: number[];
  entrances: Entrance[];
  /** 付け替えられずに消えた出入口 */
  removed: Entrance[];
}

/**
 * 敷地の頂点列が oldRing から newRing に変わったときの、道路の辺・出入口・「交差点」の印の付け替え。
 * 対応が取れない変化なら、すべて消す。
 */
export function remapSiteRefs(
  oldRing: Ring,
  newRing: Ring,
  roadEdges: readonly number[],
  entrances: readonly Entrance[],
  intersectionVertices: readonly number[] = [],
): RemapResult {
  const sources = edgeSources(oldRing, newRing);
  const corr = vertexCorrespondence(oldRing, newRing);
  if (!sources || !corr) {
    return { roadEdges: [], intersectionVertices: [], entrances: [], removed: [...entrances] };
  }

  const marked = new Set(intersectionVertices);
  const newMarked: number[] = [];
  corr.forEach((oldV, j) => {
    if (oldV >= 0 && marked.has(oldV)) newMarked.push(j);
  });

  const road = new Set(roadEdges);
  const newRoad: number[] = [];
  sources.forEach((src, j) => {
    if (src.some((e) => road.has(e))) newRoad.push(j);
  });

  const kept: Entrance[] = [];
  const removed: Entrance[] = [];
  for (const e of entrances) {
    const oldEnds = edgeEnds(oldRing, e.edgeIndex);
    if (!oldEnds) {
      removed.push(e);
      continue;
    }
    // 元の辺の上での地上の位置
    const p = add(oldEnds[0], scale(sub(oldEnds[1], oldEnds[0]), e.t));
    let best: { edgeIndex: number; t: number; d: number } | null = null;
    sources.forEach((src, j) => {
      if (!src.includes(e.edgeIndex)) return;
      const ends = edgeEnds(newRing, j);
      if (!ends) return;
      const r = projectOnSegment(p, ends[0], ends[1]);
      if (!best || r.distanceM < best.d) best = { edgeIndex: j, t: r.t, d: r.distanceM };
    });
    const found = best as { edgeIndex: number; t: number; d: number } | null;
    if (!found) {
      removed.push(e);
      continue;
    }
    kept.push({ ...e, edgeIndex: found.edgeIndex, t: found.t });
  }
  return { roadEdges: newRoad, intersectionVertices: newMarked, entrances: kept, removed };
}

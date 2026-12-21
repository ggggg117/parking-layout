/**
 * ⑤ 閉じた図形と、つながった線の連なりを作る（設計書 M7 §3.4）。
 *
 *   1. 端点を許容誤差（IMPORT.joinTolM）以内で同じ点とみなす
 *   2. 同じレイヤーの中で、端点のグラフを作る（レイヤーをまたいではつながない）
 *   3. 各点がちょうど 2 本の線につながる連なりをたどり、始点に戻れば閉じた図形とする
 *   4. それ以外は理由を付けて「読み込めなかった要素」にする：閉じていない（隙間の長さも）・分岐がある・
 *      同じ線が重なっている
 */

import { distance, type Vec2 } from '../../geo/vec';
import type { ImportIssue, PolylinePrim, SourceRef } from './types';

/** 閉じた図形の候補（確かめる前） */
export interface RingCandidate {
  layer: string;
  points: Vec2[];
  sources: SourceRef[];
}

export interface AssembleResult {
  rings: RingCandidate[];
  issues: ImportIssue[];
}

interface Edge {
  u: number;
  v: number;
  points: Vec2[];
  source: SourceRef;
}

class UnionFind {
  private readonly parent: number[] = [];
  add(): number {
    this.parent.push(this.parent.length);
    return this.parent.length - 1;
  }
  find(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r] ?? r;
    let c = i;
    while (this.parent[c] !== r) {
      const next = this.parent[c] ?? r;
      this.parent[c] = r;
      c = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

/** 折れ線の長さと、長さの半分の位置の点 */
function lengthAndMidpoint(pts: readonly Vec2[]): { length: number; mid: Vec2 } {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += distance(pts[i - 1] as Vec2, pts[i] as Vec2);
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec2;
    const b = pts[i] as Vec2;
    const d = distance(a, b);
    if (acc + d >= total / 2 && d > 0) {
      const t = (total / 2 - acc) / d;
      return { length: total, mid: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } };
    }
    acc += d;
  }
  return { length: total, mid: pts[0] ?? { x: 0, y: 0 } };
}

/** 1 つのレイヤーの閉じていない線をつなぐ */
function joinLayer(
  layer: string,
  prims: readonly PolylinePrim[],
  tol: number,
  out: AssembleResult,
): void {
  // 1. 端点をまとめる（一辺 tol のマス目で近くの端点を探す）
  const uf = new UnionFind();
  const pts: Vec2[] = [];
  const grid = new Map<string, number[]>();
  const cell = (p: Vec2): [number, number] => [Math.floor(p.x / tol), Math.floor(p.y / tol)];
  const addPoint = (p: Vec2): number => {
    const k = uf.add();
    pts.push(p);
    const [cx, cy] = cell(p);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? [])
          if (distance(p, pts[j] as Vec2) <= tol) uf.union(k, j);
    const key = `${cx},${cy}`;
    const list = grid.get(key);
    if (list) list.push(k);
    else grid.set(key, [k]);
    return k;
  };
  const raw: Array<{ a: number; b: number; prim: PolylinePrim }> = [];
  for (const prim of prims) {
    const first = prim.points[0];
    const last = prim.points[prim.points.length - 1];
    if (!first || !last) continue;
    raw.push({ a: addPoint(first), b: addPoint(last), prim });
  }

  // 2. 線（同じ点に戻る線は、3 点以上なら閉じた図形、そうでなければ捨てる）
  const nodePos = new Map<number, Vec2>();
  const edges: Edge[] = [];
  const byPair = new Map<string, Edge[]>();
  for (const { a, b, prim } of raw) {
    const u = uf.find(a);
    const v = uf.find(b);
    if (!nodePos.has(u)) nodePos.set(u, pts[u] as Vec2);
    if (!nodePos.has(v)) nodePos.set(v, pts[v] as Vec2);
    if (u === v) {
      if (prim.points.length >= 3)
        out.rings.push({ layer, points: prim.points.slice(0, -1), sources: [prim.source] });
      continue;
    }
    const e: Edge = { u, v, points: prim.points, source: prim.source };
    const pairKey = u < v ? `${u}-${v}` : `${v}-${u}`;
    const same = byPair.get(pairKey) ?? [];
    const lm = lengthAndMidpoint(e.points);
    const dup = same.find((o) => {
      const om = lengthAndMidpoint(o.points);
      return Math.abs(om.length - lm.length) <= tol && distance(om.mid, lm.mid) <= tol;
    });
    if (dup) {
      out.issues.push({
        reason: 'overlap',
        layer,
        sources: [e.source],
        paths: [e.points],
        marks: [lm.mid],
      });
      continue;
    }
    same.push(e);
    byPair.set(pairKey, same);
    edges.push(e);
  }

  // 3. 点の次数と、つながった部分
  const degree = new Map<number, number>();
  const adj = new Map<number, number[]>();
  const comp = new UnionFind();
  const compOf = new Map<number, number>();
  const compId = (n: number): number => {
    let c = compOf.get(n);
    if (c === undefined) {
      c = comp.add();
      compOf.set(n, c);
    }
    return c;
  };
  edges.forEach((e, i) => {
    for (const n of [e.u, e.v]) {
      degree.set(n, (degree.get(n) ?? 0) + 1);
      const l = adj.get(n);
      if (l) l.push(i);
      else adj.set(n, [i]);
    }
    comp.union(compId(e.u), compId(e.v));
  });
  const groups = new Map<number, number[]>();
  edges.forEach((e, i) => {
    const g = comp.find(compId(e.u));
    const l = groups.get(g);
    if (l) l.push(i);
    else groups.set(g, [i]);
  });

  for (const idx of groups.values()) {
    const nodes = new Set<number>();
    for (const i of idx) {
      const e = edges[i] as Edge;
      nodes.add(e.u);
      nodes.add(e.v);
    }
    const sources = idx.map((i) => (edges[i] as Edge).source);
    const paths = idx.map((i) => (edges[i] as Edge).points);
    const branch = [...nodes].filter((n) => (degree.get(n) ?? 0) >= 3);
    const ends = [...nodes].filter((n) => (degree.get(n) ?? 0) === 1);
    if (branch.length > 0) {
      out.issues.push({
        reason: 'branch',
        layer,
        sources,
        paths,
        marks: branch.map((n) => nodePos.get(n) as Vec2),
      });
      continue;
    }
    if (ends.length > 0) {
      const marks = ends.map((n) => nodePos.get(n) as Vec2);
      const gap = marks.length === 2 ? distance(marks[0] as Vec2, marks[1] as Vec2) : undefined;
      out.issues.push({
        reason: 'open',
        layer,
        sources,
        paths,
        marks,
        ...(gap !== undefined ? { gapM: gap } : {}),
      });
      continue;
    }
    // すべての点の次数が 2：1 つの輪をたどる
    const used = new Set<number>();
    const ring: Vec2[] = [];
    const ringSources: SourceRef[] = [];
    const first = idx[0] as number;
    let ei = first;
    let at = (edges[first] as Edge).u;
    for (;;) {
      const e = edges[ei] as Edge;
      used.add(ei);
      ringSources.push(e.source);
      const forward = e.u === at;
      const seq = forward ? e.points : [...e.points].reverse();
      ring.push(...seq.slice(0, -1));
      at = forward ? e.v : e.u;
      const next = (adj.get(at) ?? []).find((j) => !used.has(j));
      if (next === undefined) break;
      ei = next;
    }
    out.rings.push({ layer, points: ring, sources: ringSources });
  }
}

/**
 * 線を閉じた図形の候補と、読み込めなかった連なりにする。
 * 閉じた要素（CIRCLE・閉じた LWPOLYLINE）と、始点と終点が tol 以内の線は、そのまま候補にする
 */
export function assemble(prims: readonly PolylinePrim[], tol: number): AssembleResult {
  const out: AssembleResult = { rings: [], issues: [] };
  const open = new Map<string, PolylinePrim[]>();
  for (const p of prims) {
    const first = p.points[0];
    const last = p.points[p.points.length - 1];
    if (!first || !last) continue;
    if (p.closed) {
      out.rings.push({ layer: p.layer, points: p.points, sources: [p.source] });
      continue;
    }
    if (p.points.length >= 3 && distance(first, last) <= tol) {
      out.rings.push({ layer: p.layer, points: p.points.slice(0, -1), sources: [p.source] });
      continue;
    }
    const list = open.get(p.layer);
    if (list) list.push(p);
    else open.set(p.layer, [p]);
  }
  for (const [layer, list] of open) joinLayer(layer, list, tol, out);
  return out;
}

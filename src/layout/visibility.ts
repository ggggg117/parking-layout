/**
 * 多角形の領域の中の最短経路（可視グラフ）。コネクタの経路探索に使う（設計書 §5.7）。純粋関数。
 *
 * 領域は、通れる空間 F を「通路の幅の半分」だけ縮めたもの（中心線がこの中にあれば、通路の帯は F に
 * 収まる）。領域の頂点をノードとし、互いに見通せる（線分が領域の外に出ない）頂点どうしを結ぶ。
 * 最短経路は「出発の線分の集合」から「到着の線分の集合」へのもの（出入口は長さ 0 の線分）。
 */

import type { PolygonM } from '../domain/types';
import { pointInPolygon, segmentsProperlyIntersect } from '../geo/polygon';
import { EPS_M, add, distance, dot, scale, sub, type Vec2 } from '../geo/vec';

export interface Seg {
  a: Vec2;
  b: Vec2;
}

export interface VisDomain {
  polys: PolygonM[];
  edges: Seg[];
  nodes: Vec2[];
  /** 見通せるノードどうし：[相手のノード, 距離] */
  adj: Array<Array<[number, number]>>;
}

/** 点から線分への最も近い点と、線分上の位置 t（0〜1） */
export function nearestOnSeg(p: Vec2, s: Seg): { q: Vec2; t: number } {
  const d = sub(s.b, s.a);
  const L2 = dot(d, d);
  if (L2 < 1e-18) return { q: s.a, t: 0 };
  const t = Math.min(1, Math.max(0, dot(sub(p, s.a), d) / L2));
  return { q: add(s.a, scale(d, t)), t };
}

function distToSeg(p: Vec2, s: Seg): number {
  return distance(p, nearestOnSeg(p, s).q);
}

/** 点が領域の内側、または境界から eps 以内にあるか */
export function insideOrOn(dom: Pick<VisDomain, 'polys' | 'edges'>, p: Vec2, eps = EPS_M): boolean {
  if (dom.polys.some((poly) => pointInPolygon(p, poly))) return true;
  return dom.edges.some((e) => distToSeg(p, e) <= eps);
}

/** 線分 pq の上にある領域の頂点の位置 t（端点を除く） */
function vertexParams(dom: VisDomain, p: Vec2, q: Vec2): number[] {
  const d = sub(q, p);
  const L2 = dot(d, d);
  if (L2 < 1e-18) return [];
  const out: number[] = [];
  for (const v of dom.nodes) {
    const t = dot(sub(v, p), d) / L2;
    if (t <= 1e-9 || t >= 1 - 1e-9) continue;
    const foot = add(p, scale(d, t));
    if (distance(foot, v) < 1e-7) out.push(t);
  }
  return out;
}

/** 線分 pq が領域の外に出ないか（境界の上を通るのは可） */
export function visible(dom: VisDomain, p: Vec2, q: Vec2): boolean {
  if (distance(p, q) < 1e-9) return insideOrOn(dom, p);
  for (const e of dom.edges) {
    if (segmentsProperlyIntersect(p, q, e.a, e.b)) return false;
  }
  // 頂点を通る場合は、頂点で区切った各部分の中点で内外を判定する
  const ts = [0, ...vertexParams(dom, p, q).sort((x, y) => x - y), 1];
  const d = sub(q, p);
  for (let i = 0; i + 1 < ts.length; i++) {
    const m = add(p, scale(d, ((ts[i] as number) + (ts[i + 1] as number)) / 2));
    if (!insideOrOn(dom, m, 1e-6)) return false;
  }
  return true;
}

export function createDomain(polys: PolygonM[]): VisDomain {
  const edges: Seg[] = [];
  const nodes: Vec2[] = [];
  for (const poly of polys) {
    for (const r of [poly.outer, ...poly.holes]) {
      const n = r.length;
      for (let i = 0; i < n; i++) {
        const a = r[i] as Vec2;
        edges.push({ a, b: r[(i + 1) % n] as Vec2 });
        nodes.push(a);
      }
    }
  }
  const dom: VisDomain = { polys, edges, nodes, adj: nodes.map(() => []) };
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i] as Vec2;
      const b = nodes[j] as Vec2;
      if (visible(dom, a, b)) {
        const w = distance(a, b);
        (dom.adj[i] as Array<[number, number]>).push([j, w]);
        (dom.adj[j] as Array<[number, number]>).push([i, w]);
      }
    }
  }
  return dom;
}

/** 線分を領域で切り取り、領域の中にある部分（閉じた線分）を返す */
export function clipSegment(dom: VisDomain, s: Seg): Seg[] {
  const d = sub(s.b, s.a);
  const L = Math.hypot(d.x, d.y);
  if (L < 1e-9) return insideOrOn(dom, s.a) ? [s] : [];
  const ts = new Set<number>([0, 1]);
  for (const e of dom.edges) {
    const r = sub(e.b, e.a);
    const den = d.x * r.y - d.y * r.x;
    if (Math.abs(den) < 1e-15) continue;
    const w = sub(e.a, s.a);
    const t = (w.x * r.y - w.y * r.x) / den;
    const u = (w.x * d.y - w.y * d.x) / den;
    if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) ts.add(t);
  }
  for (const t of vertexParams(dom, s.a, s.b)) ts.add(t);
  const sorted = [...ts].sort((x, y) => x - y);
  const out: Seg[] = [];
  let cur: [number, number] | null = null;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const t0 = sorted[i] as number;
    const t1 = sorted[i + 1] as number;
    if ((t1 - t0) * L < 1e-9) continue;
    const m = add(s.a, scale(d, (t0 + t1) / 2));
    if (insideOrOn(dom, m, 1e-6)) {
      if (cur && Math.abs(cur[1] - t0) < 1e-12) cur[1] = t1;
      else {
        if (cur) out.push({ a: add(s.a, scale(d, cur[0])), b: add(s.a, scale(d, cur[1])) });
        cur = [t0, t1];
      }
    }
  }
  if (cur) out.push({ a: add(s.a, scale(d, cur[0])), b: add(s.a, scale(d, cur[1])) });
  return out;
}

/** 2 本の線分の最も近い点の組 */
export function closestBetween(s: Seg, t: Seg): [Vec2, Vec2] {
  const cands: Array<[Vec2, Vec2]> = [
    [s.a, nearestOnSeg(s.a, t).q],
    [s.b, nearestOnSeg(s.b, t).q],
    [nearestOnSeg(t.a, s).q, t.a],
    [nearestOnSeg(t.b, s).q, t.b],
  ];
  // 交差していれば交点
  if (segmentsProperlyIntersect(s.a, s.b, t.a, t.b)) {
    const d = sub(s.b, s.a);
    const r = sub(t.b, t.a);
    const den = d.x * r.y - d.y * r.x;
    const w = sub(t.a, s.a);
    const k = (w.x * r.y - w.y * r.x) / den;
    const x = add(s.a, scale(d, k));
    return [x, x];
  }
  let best = cands[0] as [Vec2, Vec2];
  for (const c of cands) if (distance(c[0], c[1]) < distance(best[0], best[1])) best = c;
  return best;
}

export interface PathResult {
  /** 出発の線分上の点から到着の線分上の点までの折れ線 */
  path: Vec2[];
  length: number;
  /** 到着した線分の番号 */
  target: number;
}

/**
 * 出発の線分の集合から到着の線分の集合への最短経路（近似：到着の線分へは、各ノードから最も近い点へ
 * 向かう）。出発・到着の線分は領域の中にあること（clipSegment で切り取ったもの）。
 */
export function shortestPath(
  dom: VisDomain,
  sources: readonly Seg[],
  targets: readonly Seg[],
): PathResult | null {
  if (sources.length === 0 || targets.length === 0) return null;
  const n = dom.nodes.length;
  const dist = new Array<number>(n).fill(Number.POSITIVE_INFINITY);
  const prev = new Array<number>(n).fill(-1);
  const start = new Array<Vec2 | null>(n).fill(null);
  for (let i = 0; i < n; i++) {
    const v = dom.nodes[i] as Vec2;
    for (const s of sources) {
      const { q } = nearestOnSeg(v, s);
      const dv = distance(q, v);
      if (dv < (dist[i] as number) && visible(dom, q, v)) {
        dist[i] = dv;
        start[i] = q;
      }
    }
  }
  // Dijkstra（ノードは数十なので単純な実装）
  const done = new Array<boolean>(n).fill(false);
  for (;;) {
    let u = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (!done[i] && (dist[i] as number) < best) {
        best = dist[i] as number;
        u = i;
      }
    }
    if (u < 0) break;
    done[u] = true;
    for (const [v, w] of dom.adj[u] as Array<[number, number]>) {
      if (best + w < (dist[v] as number)) {
        dist[v] = best + w;
        prev[v] = u;
      }
    }
  }

  let bestLen = Number.POSITIVE_INFINITY;
  let bestPath: Vec2[] | null = null;
  let bestTarget = -1;
  // 出発の線分から到着の線分へ直接
  sources.forEach((s) => {
    targets.forEach((t, ti) => {
      const [p, q] = closestBetween(s, t);
      const L = distance(p, q);
      if (L < bestLen && visible(dom, p, q)) {
        bestLen = L;
        bestPath = [p, q];
        bestTarget = ti;
      }
    });
  });
  // ノードを経由して
  for (let i = 0; i < n; i++) {
    const di = dist[i] as number;
    if (!Number.isFinite(di) || di >= bestLen) continue;
    const v = dom.nodes[i] as Vec2;
    targets.forEach((t, ti) => {
      const { q } = nearestOnSeg(v, t);
      const L = di + distance(v, q);
      if (L < bestLen && visible(dom, v, q)) {
        bestLen = L;
        const chain: Vec2[] = [q];
        let k = i;
        while (k >= 0) {
          chain.push(dom.nodes[k] as Vec2);
          if (prev[k] === -1) {
            const st = start[k];
            if (st) chain.push(st);
          }
          k = prev[k] as number;
        }
        bestPath = chain.reverse();
        bestTarget = ti;
      }
    });
  }
  if (!bestPath) return null;
  return { path: dedupe(bestPath), length: bestLen, target: bestTarget };
}

/** 連続する同じ点を除く */
export function dedupe(path: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of path) {
    const last = out[out.length - 1];
    if (!last || distance(last, p) > 1e-9) out.push(p);
  }
  return out;
}

/**
 * 配置の結果の検査（仕様 10.2 の性質）。プロパティベーステストと固定ケースのテストで共有する。
 * 違反の説明の一覧を返す（空なら合格）。
 *
 *   1. 区画どうしが重ならない（共通部分の面積 < 1e-4 ㎡）
 *   2. すべての区画が配置可能領域の内側にある
 *   3. すべての区画が、いずれかの出入口から到達できる（車路のグラフを、ここで別にたどる）
 *   4. 区画と車路（主車路・横断車路・コネクタ）、転回スペース、隅切りが重ならない
 */

import type { Aisle, Entrance, LayoutResult, PolygonM, Ring, Stall } from '../../src/domain/types';
import {
  containsConvexRing,
  convexRingsOverlap,
  ensureCCW,
  signedArea,
} from '../../src/geo/polygon';
import {
  EPS_AREA_M2,
  EPS_GEOM_M,
  EPS_M,
  distance,
  dot,
  normalize,
  sub,
  type Vec2,
} from '../../src/geo/vec';
import { buildGraph, type GEdge } from '../../src/layout/graph';
import { aisleRects } from '../../src/layout/metrics';

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function box(r: Ring): Box {
  const xs = r.map((v) => v.x);
  const ys = r.map((v) => v.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const boxesMeet = (a: Box, b: Box): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * 多角形 subject と凸多角形 clip の共通部分の面積。浮動小数点のまま Sutherland–Hodgman で切り取る
 * （subject が凹でも、切り取った結果の面積は正しい。結果が分かれるときにできる往復の辺は面積に
 * 寄与しない）。clipper の mm への丸めを避けるため。
 */
export function overlapArea(subject: Ring, convexClip: Ring): number {
  const clip = ensureCCW(convexClip);
  let out: Vec2[] = [...subject];
  const n = clip.length;
  for (let i = 0; i < n && out.length > 0; i++) {
    const a = clip[i] as Vec2;
    const b = clip[(i + 1) % n] as Vec2;
    const side = (p: Vec2): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k] as Vec2;
      const q = input[(k + 1) % input.length] as Vec2;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      }
    }
  }
  return Math.abs(signedArea(out));
}

/** 区画の前辺（車路の帯の縁に乗る辺）の中点の、車路の中心線に沿った位置 */
function frontS(stall: Stall, aisle: Aisle): number | null {
  const a = aisle.centerline[0] as Vec2;
  const b = aisle.centerline[aisle.centerline.length - 1] as Vec2;
  const u = normalize(sub(b, a));
  const nrm = { x: -u.y, y: u.x };
  const off = (p: Vec2): number => Math.abs(dot(sub(p, a), nrm));
  const n = stall.polygon.length;
  for (let k = 0; k < n; k++) {
    const p = stall.polygon[k] as Vec2;
    const q = stall.polygon[(k + 1) % n] as Vec2;
    if (Math.abs(off(p) - aisle.widthM / 2) < 1e-6 && Math.abs(off(q) - aisle.widthM / 2) < 1e-6) {
      return dot(sub({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, a), u);
    }
  }
  return null;
}

/** 出入口から（向きを守って）たどれない区画 */
function unreachable(r: LayoutResult, entrances: readonly Entrance[]): string[] {
  const out: string[] = [];
  const entryIds = new Set(entrances.filter((e) => e.kind !== 'out').map((e) => `cn-${e.id}`));
  if (entryIds.size === 0) entrances.forEach((e) => entryIds.add(`cn-${e.id}`));
  const starts = r.connectors
    .filter((c) => entryIds.has(c.id))
    .map((c) => ({ p: c.centerline[0] as Vec2, entry: true, exit: true }));
  if (starts.length === 0) return ['区画があるのに、入口からのコネクタがない'];
  const g = buildGraph(
    [...r.aisles, ...r.connectors].map((a) => ({
      id: a.id,
      kind: a.kind,
      pts: a.centerline,
      widthM: a.widthM,
      oneWay: a.oneWay,
      ...(a.direction !== undefined ? { direction: a.direction } : {}),
    })),
    starts,
  );
  const seen = g.nodes.map((nd) => nd.entrance);
  const queue = seen.flatMap((v, i) => (v ? [i] : []));
  while (queue.length > 0) {
    const u = queue.shift() as number;
    for (const ei of g.adj[u] as number[]) {
      const e = g.edges[ei] as GEdge;
      const v = e.a === u && e.fwd ? e.b : e.b === u && e.bwd ? e.a : -1;
      if (v >= 0 && !seen[v]) {
        seen[v] = true;
        queue.push(v);
      }
    }
  }
  const byId = new Map(r.aisles.map((a) => [a.id, a]));
  for (const s of r.stalls) {
    const aisle = byId.get(s.aisleId);
    if (!aisle) {
      out.push(`区画 ${s.id} の車路 ${s.aisleId} が出力にない`);
      continue;
    }
    const sv = frontS(s, aisle);
    if (sv === null) {
      out.push(`区画 ${s.id} の前辺が車路 ${aisle.id} の縁に乗っていない`);
      continue;
    }
    const len = distance(aisle.centerline[0] as Vec2, aisle.centerline[1] as Vec2);
    if (sv < -1e-3 || sv > len + 1e-3) {
      out.push(`区画 ${s.id} の前辺が車路 ${aisle.id} の範囲の外`);
    }
    const edges = g.edges.filter(
      (e) => e.aisleId === aisle.id && e.s0 - 1e-6 <= sv + 1e-3 && sv - 1e-3 <= e.s1 + 1e-6,
    );
    // 区画の前辺の中点が乗る区間に、入口から（向きを守って）入れる
    const ok = edges.some((e) => {
      if (e.fwd && seen[e.a]) return true;
      if (e.bwd && seen[e.b]) return true;
      // 横断車路の帯の中の短い切れ端は、交差点に来られればよい
      const leafA = (g.adj[e.a] as number[]).length === 1;
      const leafB = (g.adj[e.b] as number[]).length === 1;
      return (leafA && seen[e.b] === true) || (leafB && seen[e.a] === true);
    });
    if (!ok) out.push(`区画 ${s.id} に入口から到達できない`);
  }
  return out;
}

/**
 * 1〜4 の違反の一覧。entrances が空のときは、すべての車路を通れるものとし、3 は確かめない。
 */
export function checkLayout(
  r: LayoutResult,
  entrances: readonly Entrance[],
  islands: readonly PolygonM[],
): string[] {
  const out: string[] = [];
  const stalls = r.stalls.map((s) => ({ s, b: box(s.polygon) }));

  // 1. 区画どうしが重ならない
  for (let i = 0; i < stalls.length; i++) {
    for (let j = i + 1; j < stalls.length; j++) {
      const p = stalls[i] as (typeof stalls)[number];
      const q = stalls[j] as (typeof stalls)[number];
      if (!boxesMeet(p.b, q.b)) continue;
      if (!convexRingsOverlap(p.s.polygon, q.s.polygon, EPS_GEOM_M)) continue;
      const a = overlapArea(p.s.polygon, q.s.polygon);
      if (a >= EPS_AREA_M2) out.push(`区画 ${p.s.id} と ${q.s.id} が ${a} ㎡ 重なる`);
    }
  }

  // 2. 配置可能領域の内側
  for (const { s } of stalls) {
    if (!islands.some((is) => containsConvexRing(is, s.polygon, EPS_M))) {
      out.push(`区画 ${s.id} が配置可能領域の外にはみ出す`);
    }
  }

  // 4. 区画と車路・コネクタ・転回スペース・隅切りが重ならない
  const obstacles = [
    ...[...r.aisles, ...r.connectors].flatMap((a) =>
      aisleRects(a).map((x) => ({ x, what: `車路 ${a.id}`, convex: true })),
    ),
    ...r.turnarounds.map((x, i) => ({ x, what: `転回スペース ${i + 1}`, convex: true })),
    // 隅切りの外形は凹なので、区画（凸）の側で切り取る
    ...r.cornerCuts.map((x, i) => ({ x, what: `隅切り ${i + 1}`, convex: false })),
  ].map((o) => ({ ...o, b: box(o.x) }));
  for (const { s, b } of stalls) {
    for (const o of obstacles) {
      if (!boxesMeet(b, o.b)) continue;
      if (o.convex && !convexRingsOverlap(s.polygon, o.x, EPS_GEOM_M)) continue;
      const a = overlapArea(o.x, s.polygon);
      if (a >= EPS_AREA_M2) out.push(`区画 ${s.id} と${o.what}が ${a} ㎡ 重なる`);
    }
  }

  // 3. 出入口から到達できる
  if (r.stalls.length > 0 && entrances.length > 0) out.push(...unreachable(r, entrances));
  return out;
}

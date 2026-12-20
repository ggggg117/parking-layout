/**
 * 動線の検証（仕様 7.5 の 2〜5、設計書 §5.7）。グラフ（graph.ts）を調べる純粋関数。
 *
 * - 端の切れ端：主車路の端が横断車路の帯の中に少しだけ突き出た部分（長さが交わる車路の幅の半分以下）は、
 *   交差点の一部とみなす（行き止まりに数えない。交差点に来られて抜けられれば通れる）。
 * - 通れる区間：入口から来られて、出口へ抜けられる区間（一方通行は向きつきで判定）。
 * - 行き止まり：出入口でない次数 1 のノード。最寄りの分岐までの長さが maxDeadEndLengthM を超えるものは、
 *   転回スペースを置くか短くする（どちらにするかは呼び出し側で、削除される台数で決める）。
 * - 回転の検証（DECISIONS Q10）：曲がるたびに、外側半径 minTurningRadiusM の円弧を外側の縁に接するように
 *   置き、内側半径（外側半径 − 車幅 − 余裕）までの扇形を空ける。扇形に重なる区画を削除する（隅切り）。
 */

import { CIRCULATION } from '../config/search';
import type { Standards } from '../config/standards';
import type { Ring } from '../domain/types';
import { EPS_M, add, cross, distance, dot, normalize, scale, sub, type Vec2 } from '../geo/vec';
import { edgeUsable, reachability, type GEdge, type Graph } from './graph';
import { intersectIntervals, mergeIntervals, type Interval } from './intervals';

export interface GraphAnalysis {
  fromEntry: boolean[];
  toExit: boolean[];
  /** 端の切れ端（交差点の一部とみなす） */
  stub: boolean[];
  /** 通れる区間（切れ端を含む） */
  usable: boolean[];
}

const other = (e: GEdge, n: number): number => (e.a === n ? e.b : e.a);

/**
 * @param assumeAll 出入口がないとき true：すべての区間を通れるものとみなす（配置だけを見せる）
 */
export function analyze(g: Graph, assumeAll = false): GraphAnalysis {
  const r = assumeAll
    ? { fromEntry: g.nodes.map(() => true), toExit: g.nodes.map(() => true) }
    : reachability(g);
  const stub = g.edges.map(() => false);
  g.edges.forEach((e, i) => {
    for (const leaf of [e.a, e.b]) {
      const ln = g.nodes[leaf];
      if (!ln || ln.entrance || (g.adj[leaf] as number[]).length !== 1) continue;
      const m = other(e, leaf);
      let w = 0;
      for (const ej of g.adj[m] as number[]) {
        if (ej !== i) w = Math.max(w, (g.edges[ej] as GEdge).widthM);
      }
      if (w > 0 && e.len <= w / 2 + EPS_M) stub[i] = true;
    }
  });
  const usable = g.edges.map((e, i) => {
    if (!stub[i]) return edgeUsable(e, r);
    const ln = (g.adj[e.a] as number[]).length === 1 ? e.a : e.b;
    const m = other(e, ln);
    return r.fromEntry[m] === true && r.toExit[m] === true;
  });
  return { ...r, stub, usable };
}

/** 車路ごとに、通れる区間の範囲（中心線に沿った長さ s の区間） */
export function usableRanges(g: Graph, an: GraphAnalysis): Map<string, Interval[]> {
  const raw = new Map<string, Interval[]>();
  g.edges.forEach((e, i) => {
    if (!raw.has(e.aisleId)) raw.set(e.aisleId, []);
    if (an.usable[i]) (raw.get(e.aisleId) as Interval[]).push([e.s0, e.s1]);
  });
  const out = new Map<string, Interval[]>();
  for (const [k, v] of raw) out.set(k, mergeIntervals(v));
  return out;
}

/**
 * 車路の、交わる車路の帯の外にある長さ（区画を面させられる長さの目安。DECISIONS M4-Q1）。
 * 交点ごとに、交わる車路の最大の幅の帯 [s − w/2, s + w/2] を除く
 */
export function aisleFrontage(g: Graph, aisleId: string): number {
  const own: Interval[] = [];
  const bands: Interval[] = [];
  g.edges.forEach((e) => {
    if (e.aisleId !== aisleId) return;
    own.push([e.s0, e.s1]);
    for (const [n, s] of [
      [e.a, e.s0],
      [e.b, e.s1],
    ] as const) {
      let w = 0;
      for (const ej of g.adj[n] as number[]) {
        const f = g.edges[ej] as GEdge;
        if (f.aisleId !== aisleId) w = Math.max(w, f.widthM);
      }
      if (w > 0) bands.push([s - w / 2, s + w / 2]);
    }
  });
  const len = (ivs: readonly Interval[]): number => ivs.reduce((t, [a, b]) => t + (b - a), 0);
  const mine = mergeIntervals(own);
  return len(mine) - len(intersectIntervals(mine, mergeIntervals(bands)));
}

/** 車路のうち、ほかの車路や出入口と交わるノードの範囲（junctionSpan の結果） */
export interface JunctionSpan {
  /** 交わるノードの最小の s と最大の s */
  span: Interval;
  /** 両端の交わるノードで交わる車路の最大の幅の半分（出入口だけのノードは 0） */
  halfWidth: [number, number];
}

/**
 * 車路のうち、ほかの車路（コネクタを含む）や出入口と交わるノードの範囲 [最小の s, 最大の s] と、
 * 両端で交わる車路の幅の半分。交わるノードがなければ null。細片の主車路を出力するときに、
 * 交わる点のあいだ（両端は交わる車路の帯の外の縁まで）だけを残すために使う（DECISIONS M5-Q1-2）
 */
export function junctionSpan(g: Graph, aisleId: string): JunctionSpan | null {
  const joints: Array<{ s: number; w: number }> = [];
  g.edges.forEach((e) => {
    if (e.aisleId !== aisleId) return;
    for (const [n, s] of [
      [e.a, e.s0],
      [e.b, e.s1],
    ] as const) {
      let w = 0;
      let joined = g.nodes[n]?.entrance === true;
      for (const ej of g.adj[n] ?? []) {
        const f = g.edges[ej];
        if (!f || f.aisleId === aisleId) continue;
        joined = true;
        w = Math.max(w, f.widthM);
      }
      if (joined) joints.push({ s, w });
    }
  });
  if (joints.length === 0) return null;
  const lo = Math.min(...joints.map((j) => j.s));
  const hi = Math.max(...joints.map((j) => j.s));
  const half = (at: number): number =>
    Math.max(0, ...joints.filter((j) => Math.abs(j.s - at) <= EPS_M).map((j) => j.w / 2));
  return { span: [lo, hi], halfWidth: [half(lo), half(hi)] };
}

export interface DeadEnd {
  /** 行き止まりの端のノード */
  leaf: number;
  /** 最寄りの分岐（または出入口）のノード */
  branchNode: number;
  /** 端から分岐までのエッジ（端の側から順） */
  edges: number[];
  length: number;
}

/** 通れる区間（切れ端を除く）でできた網の、行き止まり */
export function findDeadEnds(g: Graph, an: GraphAnalysis): DeadEnd[] {
  const live = (i: number): boolean => an.usable[i] === true && an.stub[i] !== true;
  const deg = g.nodes.map((_, n) => (g.adj[n] as number[]).filter(live).length);
  const out: DeadEnd[] = [];
  g.nodes.forEach((node, leaf) => {
    if (node.entrance || deg[leaf] !== 1) return;
    const edges: number[] = [];
    let length = 0;
    let cur = leaf;
    let prevEdge = -1;
    for (let guard = 0; guard < g.edges.length + 1; guard++) {
      const next = (g.adj[cur] as number[]).find((i) => live(i) && i !== prevEdge);
      if (next === undefined) break;
      const e = g.edges[next] as GEdge;
      edges.push(next);
      length += e.len;
      prevEdge = next;
      cur = other(e, cur);
      const n = g.nodes[cur];
      if (!n || n.entrance || deg[cur] !== 2) break;
    }
    out.push({ leaf, branchNode: cur, edges, length });
  });
  return out;
}

/**
 * 行き止まりの端に置く転回スペース（長さ lengthM、奥行き depthM の長方形。設計書 R15）。
 * side は車路の左（+1）か右（−1）。
 */
export function turnaroundRect(
  g: Graph,
  de: DeadEnd,
  side: 1 | -1,
  lengthM: number,
  depthM: number,
): Ring | null {
  const first = de.edges[0];
  if (first === undefined) return null;
  const e = g.edges[first] as GEdge;
  const p = (g.nodes[de.leaf] as { p: Vec2 }).p;
  const q = (g.nodes[other(e, de.leaf)] as { p: Vec2 }).p;
  if (distance(p, q) < EPS_M) return null;
  const u = normalize(sub(q, p));
  const n = scale({ x: -u.y, y: u.x }, side);
  const h = e.widthM / 2;
  const a = add(p, scale(n, h));
  const b = add(add(p, scale(u, lengthM)), scale(n, h));
  const c = add(add(p, scale(u, lengthM)), scale(n, h + depthM));
  const d = add(p, scale(n, h + depthM));
  return side === 1 ? [a, b, c, d] : [a, d, c, b];
}

export interface TurnSector {
  node: number;
  /** 扇形を分けた凸の五角形（区画との重なりの判定に使う。扇形を少し広めに覆う） */
  pieces: Ring[];
  /** 扇形の外形（表示用） */
  outline: Ring;
}

/**
 * 曲がりの扇形（回転の検証。DECISIONS Q10）。
 * 進入の向き u1・幅 w1、退出の向き u2・幅 w2 のとき、外側の縁（左折なら右側の縁）の 2 本の直線に
 * 半径 R の円が接する中心 C を求め、C のまわりの半径 r_in〜R の扇形を返す。
 */
export function turnSector(
  J: Vec2,
  u1: Vec2,
  w1: number,
  u2: Vec2,
  w2: number,
  std: Standards,
): { pieces: Ring[]; outline: Ring } | null {
  const c12 = cross(u1, u2);
  const phi = Math.atan2(Math.abs(c12), dot(u1, u2));
  const deg = (phi * 180) / Math.PI;
  if (deg < CIRCULATION.turnMinDeg || deg > CIRCULATION.turnMaxDeg) return null;
  const s = c12 > 0 ? 1 : -1;
  const R = std.minTurningRadiusM;
  const rIn = Math.max(0, R - std.turning.vehicleWidthM - std.turning.marginM);
  // 外側の法線：左折なら右、右折なら左
  const outer = (u: Vec2): Vec2 => (s > 0 ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x });
  const o1 = outer(u1);
  const o2 = outer(u2);
  const A = add(J, scale(o1, w1 / 2 - R));
  const B = add(J, scale(o2, w2 / 2 - R));
  const t = cross(sub(B, A), u2) / c12;
  const C = add(A, scale(u1, t));
  const m = Math.max(1, Math.ceil(deg / CIRCULATION.turnArcStepDeg - 1e-9));
  const a0 = Math.atan2(o1.y, o1.x);
  const step = phi / m;
  const dirAt = (th: number): Vec2 => ({ x: Math.cos(a0 + s * th), y: Math.sin(a0 + s * th) });
  // 外側の円弧は外接する折れ線で覆う（接線どうしの交点。両端の辺は車路の外側の縁の上にあるので、
  // 車路の外にははみ出さない）。内側の円弧は内接する折れ線（弦）で、どちらも扇形を少し広めに取る
  const tangentAt = (k: number): Vec2 => add(C, scale(dirAt(k * step), R));
  const cornerAt = (k: number): Vec2 =>
    add(C, scale(dirAt((k + 0.5) * step), R / Math.cos(step / 2)));
  const innerAt = (k: number): Vec2 => add(C, scale(dirAt(k * step), rIn));
  const pieces: Ring[] = [];
  const outerPts: Vec2[] = [tangentAt(0)];
  const innerPts: Vec2[] = [];
  for (let k = 0; k <= m; k++) innerPts.push(innerAt(k));
  for (let k = 0; k < m; k++) {
    outerPts.push(cornerAt(k), tangentAt(k + 1));
    const q: Ring = [innerAt(k), tangentAt(k), cornerAt(k), tangentAt(k + 1), innerAt(k + 1)];
    // 反時計回りにそろえる
    pieces.push(s > 0 ? q : [...q].reverse());
  }
  const outline = [...outerPts, ...[...innerPts].reverse()];
  return { pieces, outline: s > 0 ? outline : outline.reverse() };
}

/** 通れる網のすべての曲がり（ノードで、進入できるエッジから退出できるエッジへ）の扇形 */
export function turningSectors(g: Graph, an: GraphAnalysis, std: Standards): TurnSector[] {
  const live = (i: number): boolean => an.usable[i] === true && an.stub[i] !== true;
  const out: TurnSector[] = [];
  g.nodes.forEach((node, n) => {
    const inc = (g.adj[n] as number[]).filter(live);
    if (inc.length < 2) return;
    for (const ei of inc) {
      const e = g.edges[ei] as GEdge;
      const canIn = e.b === n ? e.fwd : e.bwd;
      if (!canIn) continue;
      const pIn = (g.nodes[other(e, n)] as { p: Vec2 }).p;
      const u1 = normalize(sub(node.p, pIn));
      for (const ej of inc) {
        if (ej === ei) continue;
        const f = g.edges[ej] as GEdge;
        const canOut = f.a === n ? f.fwd : f.bwd;
        if (!canOut) continue;
        const pOut = (g.nodes[other(f, n)] as { p: Vec2 }).p;
        const u2 = normalize(sub(pOut, node.p));
        const sec = turnSector(node.p, u1, e.widthM, u2, f.widthM, std);
        if (sec) out.push({ node: n, ...sec });
      }
    }
  });
  return out;
}

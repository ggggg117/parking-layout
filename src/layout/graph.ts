/**
 * 車路のグラフ（仕様 7.5 の 1・2、設計書 §5.7）。純粋関数。
 *
 * 車路（主車路・横断車路・コネクタ）の中心線を、交点・端点・ほかの中心線の端点が乗る点で区切り、
 * ノード（点）とエッジ（区間）にする。一方通行の区間は向きつき。
 * 出入口（コネクタの始点）から順方向に、出口へ逆方向にたどり、通れる区間を求める。
 */

import type { AisleKind } from '../domain/types';
import { segmentsProperlyIntersect } from '../geo/polygon';
import { EPS_M, add, distance, dot, scale, sub, type Vec2 } from '../geo/vec';

export interface NetAisle {
  id: string;
  kind: AisleKind;
  /** 中心線（折れ線） */
  pts: Vec2[];
  widthM: number;
  oneWay: boolean;
  /** 一方通行の向き（pts の順方向が 1） */
  direction?: 1 | -1;
}

export interface NetEntrance {
  p: Vec2;
  entry: boolean;
  exit: boolean;
}

export interface GNode {
  p: Vec2;
  entry: boolean;
  exit: boolean;
  /** 出入口のノード */
  entrance: boolean;
}

export interface GEdge {
  a: number;
  b: number;
  aisleId: string;
  kind: AisleKind;
  widthM: number;
  /** 車路の中心線に沿った、始点からの長さ（a の側が s0） */
  s0: number;
  s1: number;
  len: number;
  /** a → b に進める */
  fwd: boolean;
  /** b → a に進める */
  bwd: boolean;
}

export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
  /** ノードごとに、接するエッジの番号 */
  adj: number[][];
}

interface Piece {
  aisle: NetAisle;
  a: Vec2;
  b: Vec2;
  /** 車路の中心線に沿った、この区間の始点の位置 */
  sStart: number;
  len: number;
}

function piecesOf(aisles: readonly NetAisle[]): Piece[] {
  const out: Piece[] = [];
  for (const aisle of aisles) {
    let s = 0;
    for (let i = 0; i + 1 < aisle.pts.length; i++) {
      const a = aisle.pts[i] as Vec2;
      const b = aisle.pts[i + 1] as Vec2;
      const len = distance(a, b);
      if (len < EPS_M) continue;
      out.push({ aisle, a, b, sStart: s, len });
      s += len;
    }
  }
  return out;
}

/** 点 p が区間に乗るときの位置（始点からの長さ）。乗らなければ null */
function onPiece(p: Vec2, pc: Piece): number | null {
  const d = sub(pc.b, pc.a);
  const t = dot(sub(p, pc.a), d) / (pc.len * pc.len);
  if (t < -EPS_M / pc.len || t > 1 + EPS_M / pc.len) return null;
  const foot = add(pc.a, scale(d, Math.min(1, Math.max(0, t))));
  if (distance(foot, p) > EPS_M) return null;
  return Math.min(pc.len, Math.max(0, t * pc.len));
}

export function buildGraph(aisles: readonly NetAisle[], entrances: readonly NetEntrance[]): Graph {
  const pieces = piecesOf(aisles);
  const nodes: GNode[] = [];
  const nodeAt = (p: Vec2): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (distance((nodes[i] as GNode).p, p) <= EPS_M) return i;
    }
    nodes.push({ p, entry: false, exit: false, entrance: false });
    return nodes.length - 1;
  };
  for (const e of entrances) {
    const i = nodeAt(e.p);
    const n = nodes[i] as GNode;
    n.entrance = true;
    n.entry ||= e.entry;
    n.exit ||= e.exit;
  }

  // 区間ごとの区切りの位置
  const cuts: number[][] = pieces.map((pc) => [0, pc.len]);
  for (let i = 0; i < pieces.length; i++) {
    const pi = pieces[i] as Piece;
    for (let j = 0; j < pieces.length; j++) {
      if (i === j) continue;
      const pj = pieces[j] as Piece;
      if (pi.aisle === pj.aisle) continue;
      if (segmentsProperlyIntersect(pi.a, pi.b, pj.a, pj.b)) {
        const d = sub(pi.b, pi.a);
        const r = sub(pj.b, pj.a);
        const den = d.x * r.y - d.y * r.x;
        const w = sub(pj.a, pi.a);
        const t = (w.x * r.y - w.y * r.x) / den;
        (cuts[i] as number[]).push(t * pi.len);
      }
      for (const q of [pj.a, pj.b]) {
        const s = onPiece(q, pi);
        if (s !== null) (cuts[i] as number[]).push(s);
      }
    }
    for (const e of entrances) {
      const s = onPiece(e.p, pi);
      if (s !== null) (cuts[i] as number[]).push(s);
    }
  }

  const edges: GEdge[] = [];
  pieces.forEach((pc, i) => {
    const cs = [...(cuts[i] as number[])].sort((x, y) => x - y);
    const d = scale(sub(pc.b, pc.a), 1 / pc.len);
    const ss: number[] = [];
    for (const s of cs)
      if (ss.length === 0 || s - (ss[ss.length - 1] as number) > EPS_M) ss.push(s);
    // 最後の点は区間の終点にそろえる
    if (ss.length > 0) ss[ss.length - 1] = pc.len;
    for (let k = 0; k + 1 < ss.length; k++) {
      const s0 = ss[k] as number;
      const s1 = ss[k + 1] as number;
      const a = nodeAt(k === 0 ? pc.a : add(pc.a, scale(d, s0)));
      const b = nodeAt(k + 1 === ss.length - 1 ? pc.b : add(pc.a, scale(d, s1)));
      if (a === b) continue;
      const { aisle } = pc;
      const dir = aisle.oneWay ? (aisle.direction ?? 1) : 0;
      edges.push({
        a,
        b,
        aisleId: aisle.id,
        kind: aisle.kind,
        widthM: aisle.widthM,
        s0: pc.sStart + s0,
        s1: pc.sStart + s1,
        len: s1 - s0,
        fwd: dir >= 0,
        bwd: dir <= 0,
      });
    }
  });

  const adj: number[][] = nodes.map(() => []);
  edges.forEach((e, i) => {
    (adj[e.a] as number[]).push(i);
    (adj[e.b] as number[]).push(i);
  });
  return { nodes, edges, adj };
}

/** 入口から順方向にたどれるノードと、出口へ逆方向にたどれるノード */
export function reachability(
  g: Graph,
  usableEdge: (i: number) => boolean = () => true,
): { fromEntry: boolean[]; toExit: boolean[] } {
  const walk = (seed: (n: GNode) => boolean, forward: boolean): boolean[] => {
    const seen = g.nodes.map(seed);
    const queue: number[] = [];
    seen.forEach((v, i) => v && queue.push(i));
    while (queue.length > 0) {
      const u = queue.shift() as number;
      for (const ei of g.adj[u] as number[]) {
        if (!usableEdge(ei)) continue;
        const e = g.edges[ei] as GEdge;
        // forward：u から出ていける向き。backward：u に入ってこられる向き
        let v = -1;
        if (e.a === u && (forward ? e.fwd : e.bwd)) v = e.b;
        else if (e.b === u && (forward ? e.bwd : e.fwd)) v = e.a;
        if (v >= 0 && !seen[v]) {
          seen[v] = true;
          queue.push(v);
        }
      }
    }
    return seen;
  };
  return { fromEntry: walk((n) => n.entry, true), toExit: walk((n) => n.exit, false) };
}

/** エッジを、入口から来て出口へ抜けられる向きに通れるか */
export function edgeUsable(
  e: GEdge,
  r: { fromEntry: readonly boolean[]; toExit: readonly boolean[] },
): boolean {
  return (
    (e.fwd && r.fromEntry[e.a] === true && r.toExit[e.b] === true) ||
    (e.bwd && r.fromEntry[e.b] === true && r.toExit[e.a] === true)
  );
}

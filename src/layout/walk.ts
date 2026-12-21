/**
 * 歩行距離と車路の横断（設計書 Q13-6、DECISIONS Q6、M7-1）。純粋関数。
 *
 * 歩行距離：区画の車路側の辺の中点から建物の入口まで、建物を避けた最短距離。
 * 区画や車路は通り抜けられるものとする。建物を避ける最短経路は、建物の凸の頂点（内角が 180 度未満）
 * でだけ曲がるので、その頂点を経由する小さなグラフで求める。建物は凹（L 字など）でもよい。
 */

import type { Ring } from '../domain/types';
import {
  isConvexRing,
  segmentCrossesConvexInterior,
  segmentCrossesRingInterior,
} from '../geo/polygon';
import { cross, distance, sub, type Vec2 } from '../geo/vec';

/** 建物の内部を通るかの判定の許容誤差 [m]（建物の辺の上を歩くのは可） */
const WALK_TOL_M = 1e-6;

interface WalkGraph {
  /** 経由できる頂点（凸の頂点） */
  nodes: Vec2[];
  /** nodes どうしが建物の内部を通らずに結べるか */
  visible: boolean[][];
}

/** 建物ごとのグラフ（評価の中では同じ建物の輪郭を何度も使うので、輪郭の配列をキーにして使い回す） */
const graphs = new WeakMap<Ring, WalkGraph>();

function walkGraph(building: Ring): WalkGraph {
  const hit = graphs.get(building);
  if (hit) return hit;
  const n = building.length;
  const convex = isConvexRing(building);
  const nodes: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = building[(i + n - 1) % n] as Vec2;
    const v = building[i] as Vec2;
    const next = building[(i + 1) % n] as Vec2;
    // 外周は反時計回り。凹の頂点（右に曲がる）は最短経路の曲がり角にならない
    if (convex || cross(sub(v, prev), sub(next, v)) > 0) nodes.push(v);
  }
  const visible = nodes.map(() => new Array<boolean>(nodes.length).fill(false));
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const ok = !segmentCrossesRingInterior(
        nodes[i] as Vec2,
        nodes[j] as Vec2,
        building,
        WALK_TOL_M,
      );
      (visible[i] as boolean[])[j] = ok;
      (visible[j] as boolean[])[i] = ok;
    }
  }
  const g = { nodes, visible };
  graphs.set(building, g);
  return g;
}

/** p から target までの、建物を避けた最短経路 */
export function walkPath(p: Vec2, target: Vec2, building: Ring | null): Vec2[] {
  if (!building || !segmentCrossesRingInterior(p, target, building, WALK_TOL_M)) {
    return [p, target];
  }
  const g = walkGraph(building);
  // 0 = p、1..m = 建物の頂点、m+1 = target
  const m = g.nodes.length;
  const pts: Vec2[] = [p, ...g.nodes, target];
  const n = pts.length;
  const fromP = g.nodes.map((v) => !segmentCrossesRingInterior(p, v, building, WALK_TOL_M));
  const toT = g.nodes.map((v) => !segmentCrossesRingInterior(v, target, building, WALK_TOL_M));
  const linked = (u: number, v: number): boolean => {
    if (u > v) return linked(v, u);
    if (u === 0) return v === n - 1 ? false : (fromP[v - 1] as boolean);
    if (v === n - 1) return toT[u - 1] as boolean;
    return (g.visible[u - 1] as boolean[])[v - 1] as boolean;
  };
  const dist = new Array<number>(n).fill(Number.POSITIVE_INFINITY);
  const prev = new Array<number>(n).fill(-1);
  const done = new Array<boolean>(n).fill(false);
  dist[0] = 0;
  for (;;) {
    let u = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (!done[i] && (dist[i] as number) < best) {
        best = dist[i] as number;
        u = i;
      }
    }
    if (u < 0 || u === n - 1) break;
    done[u] = true;
    for (let v = 0; v < n; v++) {
      if (done[v] || v === u || !linked(u, v)) continue;
      const d = best + distance(pts[u] as Vec2, pts[v] as Vec2);
      if (d < (dist[v] as number)) {
        dist[v] = d;
        prev[v] = u;
      }
    }
  }
  if (m === 0 || !Number.isFinite(dist[n - 1] as number)) return [p, target];
  const out: Vec2[] = [];
  for (let k = n - 1; k >= 0; k = prev[k] as number) out.push(pts[k] as Vec2);
  return out.reverse();
}

export function pathLength(path: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i + 1 < path.length; i++) s += distance(path[i] as Vec2, path[i + 1] as Vec2);
  return s;
}

/** 経路が横切る車路の帯（凸多角形）の数。帯の縁に触れるだけのものは数えない */
export function countCrossings(path: readonly Vec2[], bands: readonly Ring[], tol = 0.01): number {
  let n = 0;
  for (const band of bands) {
    for (let i = 0; i + 1 < path.length; i++) {
      if (segmentCrossesConvexInterior(path[i] as Vec2, path[i + 1] as Vec2, band, tol)) {
        n++;
        break;
      }
    }
  }
  return n;
}

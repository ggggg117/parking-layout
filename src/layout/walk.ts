/**
 * 歩行距離と車路の横断（設計書 Q13-6、DECISIONS Q6）。純粋関数。
 *
 * 歩行距離：区画の車路側の辺の中点から建物の入口まで、建物を避けた最短距離。
 * 区画や車路は通り抜けられるものとする。建物は凸多角形（長方形）なので、建物の頂点を経由する
 * 最短経路を小さなグラフで求める。
 */

import type { Ring } from '../domain/types';
import { segmentCrossesConvexInterior } from '../geo/polygon';
import { distance, type Vec2 } from '../geo/vec';

/** 建物の内部を通るかの判定の許容誤差 [m]（建物の辺の上を歩くのは可） */
const WALK_TOL_M = 1e-6;

/** p から target までの、建物（凸多角形）を避けた最短経路 */
export function walkPath(p: Vec2, target: Vec2, building: Ring | null): Vec2[] {
  if (!building || !segmentCrossesConvexInterior(p, target, building, WALK_TOL_M)) {
    return [p, target];
  }
  const pts: Vec2[] = [p, ...building, target];
  const n = pts.length;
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
      if (done[v] || v === u) continue;
      const a = pts[u] as Vec2;
      const b = pts[v] as Vec2;
      if (segmentCrossesConvexInterior(a, b, building, WALK_TOL_M)) continue;
      const d = best + distance(a, b);
      if (d < (dist[v] as number)) {
        dist[v] = d;
        prev[v] = u;
      }
    }
  }
  if (!Number.isFinite(dist[n - 1] as number)) return [p, target];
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

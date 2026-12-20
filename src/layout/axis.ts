/**
 * 軸の角度（主車路の向き）の補助。純粋関数。
 * 軸の角度は東から反時計回りの度数で、0 以上 180 未満（向きが逆の軸は同じ軸とみなす）。
 * M4 の探索では、敷地の各辺・道路に接する辺・建物の辺に平行な角度を候補に加える（仕様 7.4）。
 */

import type { Ring } from '../domain/types';
import { distance, radToDeg, type Vec2 } from '../geo/vec';

/** 角度を 0 以上 180 未満にそろえる */
export function normalizeAxisDeg(deg: number): number {
  const r = ((deg % 180) + 180) % 180;
  // 179.9999999 などは 0 にそろえる
  return 180 - r < 1e-9 ? 0 : r;
}

/** 辺 i（頂点 i → i+1）に平行な軸の角度 */
export function edgeAxisDeg(ring: Ring, i: number): number {
  const n = ring.length;
  const a = ring[((i % n) + n) % n] as Vec2;
  const b = ring[(((i + 1) % n) + n) % n] as Vec2;
  return normalizeAxisDeg(radToDeg(Math.atan2(b.y - a.y, b.x - a.x)));
}

/**
 * 辺の中で最も長いものに平行な軸の角度。edges を渡せば、その辺の中から選ぶ。
 * 該当する辺がなければ null。
 */
export function longestEdgeAxisDeg(ring: Ring, edges?: readonly number[]): number | null {
  const n = ring.length;
  const list = edges ?? Array.from({ length: n }, (_, i) => i);
  let best: { i: number; len: number } | null = null;
  for (const i of list) {
    if (i < 0 || i >= n) continue;
    const len = distance(ring[i] as Vec2, ring[(i + 1) % n] as Vec2);
    if (!best || len > best.len) best = { i, len };
  }
  return best ? edgeAxisDeg(ring, best.i) : null;
}

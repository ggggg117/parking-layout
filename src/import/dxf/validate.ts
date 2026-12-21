/**
 * ⑥ 閉じた図形を確かめる（設計書 M7 §3.5）。
 *
 *   - 同じ点が続く（許容誤差以内）→ 取り除いて読む（理由には入れない）
 *   - 頂点が 3 未満、または面積が 0 → 「面積がない」
 *   - 辺どうしが交わる → 「自己交差」
 *   - 向きは反時計回りにそろえる
 */

import { IMPORT } from '../../config/import';
import type { Ring } from '../../domain/types';
import { ensureCCW, isSimpleRing, segmentsProperlyIntersect, signedArea } from '../../geo/polygon';
import { distance, type Vec2 } from '../../geo/vec';
import type { RingCandidate } from './assemble';
import type { DrawingShape, ImportIssue } from './types';

/** 続いて同じ点（tol 以内）を除く。最後の点と最初の点が同じなら最後を除く */
export function dropRepeatedPoints(points: readonly Vec2[], tol: number): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && distance(last, p) < tol) continue;
    out.push(p);
  }
  while (out.length > 1) {
    const first = out[0] as Vec2;
    const last = out[out.length - 1] as Vec2;
    if (distance(first, last) >= tol) break;
    out.pop();
  }
  return out;
}

export type RingCheck =
  | { ok: true; ring: Ring; areaM2: number }
  | { ok: false; reason: 'zero-area' | 'self-intersect'; points: Vec2[] };

/** 隣り合わない辺どうしが交わるか（X 字形のように面積が 0 になる形も、先にこれで見分ける） */
export function hasCrossingEdges(pts: readonly Vec2[]): boolean {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i] as Vec2;
    const b = pts[(i + 1) % n] as Vec2;
    for (let j = i + 2; j < n; j++) {
      if ((j + 1) % n === i) continue;
      if (segmentsProperlyIntersect(a, b, pts[j] as Vec2, pts[(j + 1) % n] as Vec2)) return true;
    }
  }
  return false;
}

export function checkRing(points: readonly Vec2[], tol: number): RingCheck {
  const pts = dropRepeatedPoints(points, tol);
  if (pts.length < 3) return { ok: false, reason: 'zero-area', points: pts };
  if (hasCrossingEdges(pts)) return { ok: false, reason: 'self-intersect', points: pts };
  const area = Math.abs(signedArea(pts));
  if (!(area > IMPORT.zeroAreaM2)) return { ok: false, reason: 'zero-area', points: pts };
  if (!isSimpleRing(pts)) return { ok: false, reason: 'self-intersect', points: pts };
  return { ok: true, ring: ensureCCW(pts), areaM2: area };
}

/** 候補を確かめて、取り込める図形と読み込めなかった要素に分ける */
export function validateRings(
  rings: readonly RingCandidate[],
  tol: number,
): { shapes: DrawingShape[]; issues: ImportIssue[] } {
  const shapes: DrawingShape[] = [];
  const issues: ImportIssue[] = [];
  for (const r of rings) {
    const c = checkRing(r.points, tol);
    if (c.ok) {
      const id = r.sources.map((s) => s.key).sort()[0] ?? '';
      shapes.push({ id, layer: r.layer, ring: c.ring, areaM2: c.areaM2, sources: r.sources });
    } else {
      const closed = c.points.length > 0 ? [...c.points, c.points[0] as Vec2] : [];
      issues.push({
        reason: c.reason,
        layer: r.layer,
        sources: r.sources,
        paths: [closed],
        marks: [],
      });
    }
  }
  // 元のファイルの順（ENTITIES の要素の行番号の順。ブロックの中の要素は INSERT の行番号）に並べる
  const firstLine = (x: DrawingShape): number =>
    Math.min(...x.sources.map((s) => s.insertLines[0] ?? s.line));
  shapes.sort((a, b) => firstLine(a) - firstLine(b));
  return { shapes, issues };
}

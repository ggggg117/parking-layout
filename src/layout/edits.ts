/**
 * 区画の手動編集を案に反映する（仕様 8、DECISIONS Q2・M5）。純粋関数。React や Worker に依存しない。
 *
 *   - 削除した区画の跡に重なる区画は置かない
 *   - ロックした区画はそのまま含める。案の区画と同じ位置なら置き換え（番号を保つ）、
 *     重なる案の区画は取り除く
 *   - 集計と、集計から出す警告を計算し直す。次の警告を加える：
 *       LOCKED_STALL_ORPHAN：ロックした区画に面する車路がない
 *       STALL_TOO_SMALL：区画の寸法が、種類の寸法（幅・長さ）に足りない
 *       ACCESSIBLE_SHORTFALL：車いす使用者用区画が必要数に足りない
 *       KEI_RATIO_EXCEEDED：軽自動車の区画が上限の割合を超える
 *
 * 手動編集は再計算のきっかけにしない（DECISIONS Q2）。再計算するときは、ロックした区画と削除の跡を
 * 障害物として配置可能領域から除く（buildable.ts）。
 */

import type { Standards } from '../config/standards';
import type { ManualEdits } from '../domain/project';
import type {
  Aisle,
  Building,
  LayoutResult,
  Ring,
  Site,
  Stall,
  StallKind,
  Warning,
  WarningCode,
} from '../domain/types';
import { convexRingsOverlap, pointInRing, signedArea } from '../geo/polygon';
import { EPS_M, add, distance, normalize, scale, sub, type Vec2 } from '../geo/vec';
import { requiredAccessible } from './accessible';
import { aisleRects, computeMetrics, layoutWarnings } from './metrics';

export interface EditContext {
  site: Site;
  building: Building | null;
  feeCharged: boolean;
  std: Standards;
}

/** 同じ位置とみなす頂点のずれ [m] */
const SAME_TOL_M = 0.01;
/** 区画の辺から車路を探す距離 [m]（区画の前辺は車路の縁に接する） */
const AISLE_PROBE_M = 0.2;

/** 2 つの 4 角形が同じ位置か（頂点の順と始点に関係なく、各頂点が SAME_TOL_M 以内） */
export function sameFootprint(a: Ring, b: Ring): boolean {
  if (a.length !== b.length) return false;
  return a.every((p) => b.some((q) => distance(p, q) <= SAME_TOL_M));
}

/**
 * 区画の寸法：長い辺の長さと、長い辺どうしの間隔（幅）。
 * 平行四辺形（角度付きの区画）でも、幅 W × 長さ L の長方形を含むかの判定に使える
 * （長い辺は L + W·cotθ ≥ L、間隔は前辺の幅 P·sinθ = W）
 */
export function stallExtent(polygon: Ring): { widthM: number; lengthM: number } {
  const n = polygon.length;
  let longest = 0;
  for (let i = 0; i < n; i++) {
    longest = Math.max(longest, distance(polygon[i] as Vec2, polygon[(i + 1) % n] as Vec2));
  }
  const area = Math.abs(signedArea(polygon));
  return { lengthM: longest, widthM: longest > 0 ? area / longest : 0 };
}

/** 区画の寸法が、その種類の寸法（幅・長さ）を満たすか */
export function stallFitsKind(polygon: Ring, kind: StallKind, std: Standards): boolean {
  const need = std.stall[kind];
  const e = stallExtent(polygon);
  return e.widthM >= need.w - EPS_M && e.lengthM >= need.l - EPS_M;
}

/** 区画のどれかの辺の外側すぐに、車路（主車路・横断車路・コネクタ）があるか */
export function facesAisle(polygon: Ring, aisles: readonly Aisle[]): boolean {
  const rects = aisles.flatMap((a) => aisleRects(a));
  const ccw = signedArea(polygon) > 0;
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const p = polygon[i] as Vec2;
    const q = polygon[(i + 1) % n] as Vec2;
    const d = normalize(sub(q, p));
    const out = ccw ? { x: d.y, y: -d.x } : { x: -d.y, y: d.x };
    const probe = add(scale(add(p, q), 0.5), scale(out, AISLE_PROBE_M));
    if (rects.some((r) => pointInRing(probe, r))) return true;
  }
  return false;
}

const RECOMPUTED: ReadonlySet<WarningCode> = new Set<WarningCode>([
  'AISLE_BELOW_LEGAL_MIN',
  'PARKING_ACT_TECH_STANDARD',
  'PARKING_ACT_NOTIFICATION',
  'ACCESSIBLE_SHORTFALL',
]);

const KIND_LABEL: Record<StallKind, string> = {
  standard: '標準',
  kei: '軽自動車',
  accessible: '車いす使用者用',
};

const fmt = (x: number, digits = 1): string =>
  x.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 手動編集を案に反映する。編集がなければ案をそのまま返す */
export function applyEdits(plan: LayoutResult, edits: ManualEdits, ctx: EditContext): LayoutResult {
  if (edits.lockedStalls.length === 0 && edits.deletedFootprints.length === 0) return plan;
  const { std } = ctx;
  const used = new Set<number>();
  const out: Stall[] = [];
  for (const s of plan.stalls) {
    if (edits.deletedFootprints.some((f) => convexRingsOverlap(s.polygon, f, EPS_M))) continue;
    const same = edits.lockedStalls.findIndex(
      (l, i) => !used.has(i) && sameFootprint(l.polygon, s.polygon),
    );
    if (same >= 0) {
      used.add(same);
      out.push({ ...(edits.lockedStalls[same] as Stall), locked: true });
      continue;
    }
    if (edits.lockedStalls.some((l) => convexRingsOverlap(s.polygon, l.polygon, EPS_M))) continue;
    out.push(s);
  }
  edits.lockedStalls.forEach((l, i) => {
    if (!used.has(i)) out.push({ ...l, locked: true });
  });
  const stalls = out.map((s, i) => (s.number === i + 1 ? s : { ...s, number: i + 1 }));

  const metrics = {
    ...computeMetrics({
      site: ctx.site,
      building: ctx.building,
      stalls,
      aisles: plan.aisles,
      connectors: plan.connectors,
    }),
    deadEndCount: plan.metrics.deadEndCount,
    maxWalkToEntranceM: plan.metrics.maxWalkToEntranceM,
  };

  const warnings: Warning[] = [
    ...layoutWarnings(metrics, [...plan.aisles, ...plan.connectors], ctx.feeCharged, std),
    ...plan.warnings.filter((w) => !RECOMPUTED.has(w.code)),
  ];
  const all = [...plan.aisles, ...plan.connectors];
  const orphans = stalls.filter((s) => s.locked && !facesAisle(s.polygon, all));
  if (orphans.length > 0) {
    warnings.push({
      code: 'LOCKED_STALL_ORPHAN',
      severity: 'warn',
      message: `ロックした区画 ${orphans.length} 台（${orphans.map((s) => s.number).join('・')} 番）に面する車路がありません。`,
      targetIds: orphans.map((s) => s.id),
    });
  }
  const small = stalls.filter((s) => !stallFitsKind(s.polygon, s.kind, std));
  if (small.length > 0) {
    const kinds = [...new Set(small.map((s) => s.kind))];
    warnings.push({
      code: 'STALL_TOO_SMALL',
      severity: 'warn',
      message: `区画 ${small.length} 台（${small.map((s) => s.number).join('・')} 番）の寸法が、種類の寸法に足りません（${kinds.map((k) => `${KIND_LABEL[k]} ${fmt(std.stall[k].w)} × ${fmt(std.stall[k].l)} m`).join('、')}）。`,
      targetIds: small.map((s) => s.id),
    });
  }
  const need = requiredAccessible(metrics.total, std.accessibleCountRule);
  if (metrics.accessible < need) {
    warnings.push({
      code: 'ACCESSIBLE_SHORTFALL',
      severity: 'warn',
      message: `車いす使用者用区画が必要数 ${need} 台に対して ${metrics.accessible} 台です。`,
    });
  }
  const keiCap = Math.floor(std.keiRatioDefault * metrics.total + 1e-9);
  if (metrics.kei > keiCap) {
    warnings.push({
      code: 'KEI_RATIO_EXCEEDED',
      severity: 'info',
      message: `軽自動車の区画 ${metrics.kei} 台が、上限の割合（${fmt(std.keiRatioDefault * 100, 0)}%、${keiCap} 台）を超えています。`,
    });
  }

  return {
    ...plan,
    stalls,
    metrics,
    warnings,
    scoreVector: [metrics.total, ...plan.scoreVector.slice(1)],
    score: metrics.total,
    edited: true,
  };
}

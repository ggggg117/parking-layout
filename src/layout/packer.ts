/**
 * 1 つの候補（axisDeg, offsetM, 駐車角度, 横断車路のモード）での配置（仕様 7.3、設計書 §5.6）。
 * 純粋関数。React や Worker に依存しない。
 *
 *   1. 島を −axisDeg 回転し、主車路が x の向きにそろった「列の座標系」で処理する。
 *   2. 列モジュールの並べ方を動的計画法で決める（modules.ts）。
 *   3. 主車路の帯が島に入る区間を、車路の中心線として残す。横断車路も同様（frameIsland）。
 *   4. 列の帯の中に、区画を P 間隔で並べる（自由な区間の中央にそろえる。layoutRow・rowStalls）。
 *      コネクタ・転回スペース・隅切り（M4）は「障害物」として渡し、列を詰め直す。
 *      最後に、区画が島の内側にあること（厳密な判定 C1、許容誤差 1mm）と、
 *      障害物に重ならないこと（浮動小数点の誤差だけを許す）を確かめる。
 *   5. 元の角度に戻す。
 */

import type { Standards } from '../config/standards';
import type {
  CandidateParams,
  CrossAisleMode,
  PolygonM,
  Ring,
  StallAngle,
  StallKind,
} from '../domain/types';
import { containsConvexRing, convexRingsOverlap } from '../geo/polygon';
import { EPS_GEOM_M, EPS_M, add, rotate, sub, type Vec2 } from '../geo/vec';
import { intersectIntervals, mergeIntervals, type Interval } from './intervals';
import { KEI_LAYOUT } from '../config/search';
import {
  createStripContext,
  planStrips,
  stripsUpperBound,
  type AisleDir,
  type AisleStrip,
  type RowKind,
  type RowSpec,
  type RowStrip,
  type StripContext,
  type StripPlan,
} from './modules';
import {
  crossAisleSpec,
  mainAisleSpec,
  stallDims,
  stallPolygon,
  type StallDims,
} from './stallGeometry';

export interface PackOptions {
  /** 回転の中心（大きな座標のまま回すと桁落ちするので、敷地の近くの点を使う） */
  pivot: Vec2;
  /** 出入口の開口の中点（片側の端の横断車路を置く側を決める） */
  entrancePoints: readonly Vec2[];
  /** いちばん下の主車路の進行方向（一方通行の向きを反転して再試行するとき −1） */
  firstDir?: AisleDir;
}

export interface PackedStall {
  kind: StallKind;
  polygon: Ring;
  angleDeg: StallAngle;
  /** 島の中での列のキー */
  rowKey: string;
  /** 面している主車路のキー */
  aisleKey: string;
  /** 前辺（車路に接する辺）の両端（世界座標） */
  front: [Vec2, Vec2];
  /** 列の中の位置（自由な区間の番号と、区間の中での番号） */
  slot: { interval: number; index: number };
}

export interface PackedAisle {
  key: string;
  kind: 'main' | 'cross';
  centerline: Vec2[];
  widthM: number;
  oneWay: boolean;
  direction?: 1 | -1;
}

export interface PackedRow {
  key: string;
  strip: RowStrip;
  spec: RowSpec;
  /** 向いている主車路（aisleStrips の番号） */
  faced: AisleStrip;
  /** 向いている主車路の区間ごとの進行方向（aisleFree(faced.ya) の順。区画の傾きに使う） */
  pieceDirs: AisleDir[];
  /** 2 本の主車路の間の列なら、その組の横断車路の帯（列の座標系） */
  baseObstacles: Ring[];
}

/** 1 つの島の、列の座標系での並べ方（区画を置く前の状態） */
export interface IslandFrame {
  key: string;
  angleDeg: StallAngle;
  /** 標準の区画の寸法 */
  dims: StallDims;
  /** 軽自動車の区画の寸法（DECISIONS Q3・P8） */
  keiDims: StallDims;
  /** 車いす使用者用区画の寸法（DECISIONS Q5：角度付きの列でも 90° の長方形） */
  accessible: { W: number; L: number; widthU: number; fits: boolean };
  /** 島（列の座標系） */
  R: PolygonM;
  toLocal: (p: Vec2) => Vec2;
  toWorld: (p: Vec2) => Vec2;
  ctx: StripContext;
  plan: StripPlan;
  aisleStrips: AisleStrip[];
  rows: PackedRow[];
  aisles: PackedAisle[];
}

export type SlotKind = 'standard' | 'kei' | 'accessible';

export interface RowInterval {
  iv: Interval;
  slots: SlotKind[];
  /** 向いている主車路の区間の進行方向（区画の傾き） */
  dir: AisleDir;
}

export interface RowLayout {
  row: PackedRow;
  intervals: RowInterval[];
  /** 列の座標系の障害物（区画の確認に使う） */
  obstacles: Ring[];
}

export interface IslandLayout {
  stalls: PackedStall[];
  aisles: PackedAisle[];
  plan: StripPlan;
  /** 最後の確認（C1・障害物との重なり）で除いた区画の数。通常は 0 */
  rejected: number;
}

/** 角度付きの案は横断車路を両端に置いてループにする（DECISIONS Q1） */
export function effectiveCrossMode(params: CandidateParams): CrossAisleMode {
  return params.stallAngleDeg === 90 ? params.crossAisleMode : 'both';
}

export const mainAisleKey = (islandKey: string, index: number, j: number): string =>
  `${islandKey}-a${index}-${j}`;

interface Prepared {
  R: PolygonM;
  toLocal: (p: Vec2) => Vec2;
  toWorld: (p: Vec2) => Vec2;
  ctx: StripContext;
}

/** 島を列の座標系に回し、列モジュールの文脈を作る */
function prepare(
  island: PolygonM,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): Prepared {
  const { pivot } = opts;
  const toLocal = (p: Vec2): Vec2 => rotate(sub(p, pivot), -params.axisDeg);
  const toWorld = (p: Vec2): Vec2 => add(rotate(p, params.axisDeg), pivot);
  const R: PolygonM = {
    outer: island.outer.map(toLocal),
    holes: island.holes.map((h) => h.map(toLocal)),
  };

  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const v of R.outer) {
    if (v.y < yMin) yMin = v.y;
    if (v.y > yMax) yMax = v.y;
  }

  const angle = params.stallAngleDeg;
  const dims = stallDims('standard', angle, std);
  const kei = stallDims('kei', angle, std);
  const entranceX =
    opts.entrancePoints.length > 0
      ? opts.entrancePoints.reduce((s, p) => s + toLocal(p).x, 0) / opts.entrancePoints.length
      : null;

  const ctx = createStripContext({
    polys: [R],
    y0: yMin + params.offsetM,
    yMax,
    D: dims.D,
    a: mainAisleSpec(angle, std).widthM,
    P: dims.P,
    cot: dims.cot,
    crossWidth: crossAisleSpec(angle, std).widthM,
    crossMode: effectiveCrossMode(params),
    entranceX,
    firstDir: opts.firstDir ?? 1,
    kei:
      std.keiRatioDefault > 0
        ? {
            D: kei.D,
            P: kei.P,
            ratio: std.keiRatioDefault,
            maxRows: KEI_LAYOUT.maxRows,
          }
        : null,
  });
  return { R, toLocal, toWorld, ctx };
}

/**
 * 配置直後の台数（動的計画法の値。横断車路の分は引いてある）。探索で、完全評価する候補を選ぶ順番に使う。
 * 角度付きの案では完全評価の台数がこれを超えることがあるので、枝刈りには boundIslandCount を使う
 * （DECISIONS C2・M5-Q2-3）
 */
export function fastIslandCount(
  island: PolygonM,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): number {
  return planStrips(prepare(island, params, std, opts).ctx).stalls;
}

/**
 * 完全評価の台数の上限（探索の枝刈りに使う。DECISIONS M5-Q2-2）。一方通行の向きで区画の傾きが変わる分と、
 * いちばん下の主車路の向き −1 の並べ方も含める。90° は区画が傾かず、向き付けもしないので、
 * 配置直後の台数と同じ
 */
export function boundIslandCount(
  island: PolygonM,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): number {
  const { ctx } = prepare(island, params, std, opts);
  return params.stallAngleDeg === 90 ? planStrips(ctx).stalls : stripsUpperBound(ctx);
}

export function frameIsland(
  island: PolygonM,
  islandKey: string,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): IslandFrame {
  const { R, toLocal, toWorld, ctx } = prepare(island, params, std, opts);
  const angle = params.stallAngleDeg;
  const dims = stallDims('standard', angle, std);
  const aisle = mainAisleSpec(angle, std);
  const cross = crossAisleSpec(angle, std);
  const plan = planStrips(ctx);

  const aisleStrips = plan.strips.filter((s): s is AisleStrip => s.kind === 'aisle');
  const rowStrips = plan.strips.filter((s): s is RowStrip => s.kind === 'row');
  const aisles: PackedAisle[] = [];

  // 主車路：帯が島に入る区間ごとに 1 本。中心線の向きは +x（direction は進行方向）
  for (const s of aisleStrips) {
    const ym = (s.ya + s.yb) / 2;
    ctx.aisleFree(s.ya).forEach(([l, r], j) => {
      const key = mainAisleKey(islandKey, s.index, j);
      aisles.push({
        key,
        kind: 'main',
        centerline: [toWorld({ x: l, y: ym }), toWorld({ x: r, y: ym })],
        widthM: aisle.widthM,
        oneWay: aisle.oneWay,
        ...(aisle.oneWay ? { direction: s.dir } : {}),
      });
    });
  }

  // 横断車路：隣り合う主車路の組ごと。中心線は下の車路の中心から上の車路の中心まで（+y の向き）。
  // 一方通行のループ（角度付き）では、下の車路の下流側の端で上へ、上流側の端で下へ向かう
  const bandsBetween = new Map<number, Ring[]>();
  for (let i = 0; i + 1 < aisleStrips.length; i++) {
    const lo = aisleStrips[i] as AisleStrip;
    const hi = aisleStrips[i + 1] as AisleStrip;
    const bands = ctx.crossBands(lo.ya, hi.ya);
    bandsBetween.set(lo.index, ctx.crossRings(lo.ya, hi.ya));
    const yLo = (lo.ya + lo.yb) / 2;
    const yHi = (hi.ya + hi.yb) / 2;
    bands.forEach((b, j) => {
      const [p0, p1] = b.ring as [Vec2, Vec2, Vec2, Vec2];
      const cx = (p0.x + p1.x) / 2;
      const downstream = (b.side === 'end') === (lo.dir === 1);
      const key = `${islandKey}-c${lo.index}-${j}`;
      aisles.push({
        key,
        kind: 'cross',
        centerline: [toWorld({ x: cx, y: yLo }), toWorld({ x: cx, y: yHi })],
        widthM: cross.widthM,
        oneWay: cross.oneWay,
        ...(cross.oneWay ? { direction: downstream ? 1 : -1 } : {}),
      });
    });
  }

  const rows: PackedRow[] = [];
  for (const row of rowStrips) {
    const faced = aisleStrips[row.aisleIndex];
    if (!faced) continue;
    // 2 本の主車路の間の列なら、その組の横断車路を避ける
    const lowerIndex = row.face === 'below' ? row.aisleIndex : row.aisleIndex - 1;
    const between =
      (row.face === 'below' && row.aisleIndex + 1 < aisleStrips.length) ||
      (row.face === 'above' && row.aisleIndex > 0);
    const pieceDirs = ctx.aisleFree(faced.ya).map(() => faced.dir);
    rows.push({
      key: `${islandKey}-r${row.index}`,
      strip: row,
      spec: { ya: row.ya, face: row.face, dir: faced.dir },
      faced,
      pieceDirs,
      baseObstacles: between ? (bandsBetween.get(lowerIndex) ?? []) : [],
    });
  }

  const acc = std.stall.accessible;
  const widthU = angle === 90 ? acc.w : acc.w + acc.l * dims.cot;
  return {
    key: islandKey,
    angleDeg: angle,
    dims,
    keiDims: stallDims('kei', angle, std),
    accessible: { W: acc.w, L: acc.l, widthU, fits: acc.l <= dims.D + EPS_M },
    R,
    toLocal,
    toWorld,
    ctx,
    plan,
    aisleStrips,
    rows,
    aisles,
  };
}

/**
 * 一方通行の向きだけを変えた島の枠（形は同じ）。網全体から決めた向き（orientation.ts）を当てはめる
 *
 * @param dirs 車路のキーごとの進行方向。ないキーは今の向きのまま
 */
export function redirectFrame(
  frame: IslandFrame,
  dirs: ReadonlyMap<string, AisleDir>,
): IslandFrame {
  return {
    ...frame,
    aisles: frame.aisles.map((a) => {
      const d = a.oneWay ? dirs.get(a.key) : undefined;
      return d === undefined ? a : { ...a, direction: d };
    }),
    rows: frame.rows.map((row) => ({
      ...row,
      pieceDirs: row.pieceDirs.map(
        (d, j) => dirs.get(mainAisleKey(frame.key, row.faced.index, j)) ?? d,
      ),
    })),
  };
}

/**
 * 列の区画を置ける区間と、各区間の区画（すべて標準の区画）。
 *
 * @param extraObstacles 追加の障害物（列の座標系の凸多角形。コネクタ・転回スペース・隅切り）
 * @param allowed 主車路の区間ごとに、区画を面させてよい x の範囲（行き止まりを短くしたとき、
 *                到達できない部分を除くとき）。キーがなければ区間全体
 */
export function layoutRow(
  frame: IslandFrame,
  row: PackedRow,
  extraObstacles: readonly Ring[] = [],
  allowed?: ReadonlyMap<string, readonly Interval[]>,
): RowLayout {
  const obstacles = [...row.baseObstacles, ...extraObstacles];
  const segs = frame.ctx.aisleFree(row.faced.ya);
  // 主車路の区間ごとに、区画を面させてよい範囲と進行方向（区画の傾き）
  const pieces = segs.map((sg, j) => {
    const a = allowed?.get(mainAisleKey(frame.key, row.faced.index, j));
    const ok = a === undefined ? [sg] : intersectIntervals([sg], mergeIntervals(a));
    return { ok, dir: row.pieceDirs[j] ?? row.spec.dir };
  });
  const dirs = [...new Set(pieces.map((pc) => pc.dir))];
  if (dirs.length === 0) dirs.push(row.spec.dir);
  const parts: { iv: Interval; dir: AisleDir }[] = [];
  for (const dir of dirs) {
    const free = frame.ctx.rowFree({ ...row.spec, dir }, obstacles);
    const ok = mergeIntervals(pieces.filter((pc) => pc.dir === dir).flatMap((pc) => pc.ok));
    for (const iv of intersectIntervals(free, ok)) parts.push({ iv, dir });
  }
  parts.sort((p, q) => p.iv[0] - q.iv[0]);
  const d = rowStallDims(frame, row.strip.rowKind);
  trimConverging(parts, d.D * d.cot);
  const kind: SlotKind = row.strip.rowKind;
  return {
    row,
    obstacles,
    intervals: parts
      .filter((pt) => pt.iv[1] - pt.iv[0] > EPS_M)
      .map(({ iv, dir }) => {
        const n = Math.max(0, Math.floor((iv[1] - iv[0] + EPS_M) / d.P));
        return { iv, dir, slots: Array.from({ length: n }, (): SlotKind => kind) };
      }),
  };
}

/**
 * 向きの違う隣の区間の区画が重ならないように縮める。区画の奥の辺は進行方向へ shift ずれるので、
 * 区間 [x0, x1] の区画が占める x の範囲は [x0 + min(0, dir·shift), x1 + max(0, dir·shift)]。
 * 左の区間が +x 向き、右の区間が −x 向きのとき（奥で近づくとき）だけ縮める（両方から半分ずつ）
 */
function trimConverging(parts: { iv: Interval; dir: AisleDir }[], shift: number): void {
  if (shift <= EPS_M) return;
  for (let i = 0; i + 1 < parts.length; i++) {
    const l = parts[i] as { iv: Interval; dir: AisleDir };
    const r = parts[i + 1] as { iv: Interval; dir: AisleDir };
    if (l.dir !== 1 || r.dir !== -1) continue;
    const need = 2 * shift - (r.iv[0] - l.iv[1]);
    if (need <= 0) continue;
    l.iv = [l.iv[0], Math.max(l.iv[0], l.iv[1] - need / 2)];
    r.iv = [Math.min(r.iv[1], r.iv[0] + need / 2), r.iv[1]];
  }
}

/** 列の種類の区画の寸法 */
export function rowStallDims(frame: IslandFrame, kind: RowKind): StallDims {
  return kind === 'kei' ? frame.keiDims : frame.dims;
}

/** 区画の幅（せん断後の x' で測った幅） */
export function slotWidthU(frame: IslandFrame, kind: SlotKind): number {
  if (kind === 'accessible') return frame.accessible.widthU;
  return kind === 'kei' ? frame.keiDims.P : frame.dims.P;
}

/** 区間に区画の並びが収まるか（許容誤差 1mm） */
export function slotsFit(frame: IslandFrame, iv: Interval, slots: readonly SlotKind[]): boolean {
  const total = slots.reduce((s, k) => s + slotWidthU(frame, k), 0);
  return total <= iv[1] - iv[0] + EPS_M;
}

/** 区間の区画の左端（x'）。並びを中央にそろえる */
export function slotPositions(
  frame: IslandFrame,
  iv: Interval,
  slots: readonly SlotKind[],
): number[] {
  const widths = slots.map((k) => slotWidthU(frame, k));
  const total = widths.reduce((s, w) => s + w, 0);
  let x = iv[0] + (iv[1] - iv[0] - total) / 2;
  return widths.map((w) => {
    const x0 = x;
    x += w;
    return x0;
  });
}

function bbox(r: Ring): [number, number, number, number] {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const v of r) {
    if (v.x < x0) x0 = v.x;
    if (v.y < y0) y0 = v.y;
    if (v.x > x1) x1 = v.x;
    if (v.y > y1) y1 = v.y;
  }
  return [x0, y0, x1, y1];
}

/** 列の配置から区画を作る（最後の確認で外れたものは rejected に数える） */
export function rowStalls(
  frame: IslandFrame,
  layout: RowLayout,
): { stalls: PackedStall[]; rejected: number } {
  const { row } = layout;
  const { strip } = row;
  const d = rowStallDims(frame, strip.rowKind);
  const yBack = strip.face === 'below' ? strip.yb : strip.ya;
  const towardBack = strip.face === 'below' ? 1 : -1;
  const segs = frame.ctx.aisleFree(row.faced.ya);
  const obBoxes = layout.obstacles.map(bbox);
  const stalls: PackedStall[] = [];
  let rejected = 0;
  layout.intervals.forEach((ri, ii) => {
    const xs = slotPositions(frame, ri.iv, ri.slots);
    ri.slots.forEach((kind, k) => {
      const u0 = xs[k] as number;
      let local: Ring;
      let fx0: number;
      let fx1: number;
      let angleDeg: StallAngle = frame.angleDeg;
      if (kind !== 'accessible') {
        const slope = strip.face === 'below' ? ri.dir * d.cot : -ri.dir * d.cot;
        local = stallPolygon(u0, strip.yFront, yBack, slope, d.P);
        fx0 = u0;
        fx1 = u0 + d.P;
      } else {
        // 車いす使用者用区画：90° の W × L の長方形（DECISIONS Q5）
        const { W, L } = frame.accessible;
        const X = ri.dir === 1 ? u0 + L * d.cot : u0;
        const y2 = strip.yFront + towardBack * L;
        local = [
          { x: X, y: Math.min(strip.yFront, y2) },
          { x: X + W, y: Math.min(strip.yFront, y2) },
          { x: X + W, y: Math.max(strip.yFront, y2) },
          { x: X, y: Math.max(strip.yFront, y2) },
        ];
        fx0 = X;
        fx1 = X + W;
        angleDeg = 90;
      }
      const bb = bbox(local);
      const ok =
        containsConvexRing(frame.R, local, EPS_M) &&
        layout.obstacles.every((ob, i) => {
          const b = obBoxes[i] as [number, number, number, number];
          if (b[0] >= bb[2] || b[2] <= bb[0] || b[1] >= bb[3] || b[3] <= bb[1]) return true;
          return !convexRingsOverlap(local, ob, EPS_GEOM_M);
        });
      if (!ok) {
        rejected++;
        return;
      }
      const j = segs.findIndex((sg: Interval) => sg[0] <= fx0 + EPS_M && fx1 <= sg[1] + EPS_M);
      stalls.push({
        kind,
        polygon: local.map(frame.toWorld),
        angleDeg,
        rowKey: row.key,
        aisleKey: mainAisleKey(frame.key, row.faced.index, Math.max(0, j)),
        front: [
          frame.toWorld({ x: fx0, y: strip.yFront }),
          frame.toWorld({ x: fx1, y: strip.yFront }),
        ],
        slot: { interval: ii, index: k },
      });
    });
  });
  return { stalls, rejected };
}

/** 島の全部の列に区画を置く（M3 の 1 候補の配置。障害物なし） */
export function packIsland(
  island: PolygonM,
  islandKey: string,
  params: CandidateParams,
  std: Standards,
  opts: PackOptions,
): IslandLayout {
  const frame = frameIsland(island, islandKey, params, std, opts);
  const stalls: PackedStall[] = [];
  let rejected = 0;
  for (const row of frame.rows) {
    const r = rowStalls(frame, layoutRow(frame, row));
    stalls.push(...r.stalls);
    rejected += r.rejected;
  }
  return { stalls, aisles: frame.aisles, plan: frame.plan, rejected };
}

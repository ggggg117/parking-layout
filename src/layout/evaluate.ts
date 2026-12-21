/**
 * 1 つの候補の完全評価（仕様 7.3〜7.7）。純粋関数。React や Worker に依存しない。
 *
 *   1. 島ごとに列モジュールを並べ、主車路・横断車路を決める（packer.frameIsland）
 *   2. 出入口から最寄りの車路までコネクタを通す。到達できない島があれば、島どうしをつなぐ（connectors.ts）
 *   3. 車路のグラフを作り、入口から来て出口へ抜けられる区間を求める（graph.ts・circulation.ts）
 *      角度付きの案は、網全体から一方通行の向きを決める（orientation.ts）。一方通行が原因で通れない
 *      主車路（橋・行き止まり）が残れば除外（Q11・DECISIONS M4-Q1）
 *   4. コネクタを障害物にして列を詰め直す。通れない車路（向きに関係なく出入口からつながらない主車路を
 *      含む。DECISIONS P6）とそこに面した区画は置かない（UNREACHABLE_REMOVED）
 *   5. 長い行き止まりに転回スペースを置くか、短くする（削除される台数が少ない方。DEAD_END_FIXED）
 *   6. 曲がりの扇形に重なる区画を削除する（TURNING_CUT）
 *   7. 車いす使用者用区画に置き換える（accessible.ts）。必要数に足りなければ除外（ACCESSIBLE_SHORTFALL）
 *   8. 集計・警告・評価（scoring.ts）
 */

import { CIRCULATION } from '../config/search';
import { SCORING, type ScoringWeights } from '../config/scoring';
import type { Standards } from '../config/standards';
import {
  buildingEntrancePoint,
  buildingRing,
  buildingSideMidpoint,
  buildingSideNormal,
} from '../domain/building';
import type {
  Aisle,
  CandidateParams,
  LayoutResult,
  PolygonM,
  Ring,
  Stall,
  Warning,
  WarningCode,
} from '../domain/types';
import { containsConvexRing, convexRingsOverlap, polygonArea, ringCentroid } from '../geo/polygon';
import { EPS_M, add, distance, dot, normalize, scale, sub, type Vec2 } from '../geo/vec';
import { requiredAccessible, convertSlot, revertSlot } from './accessible';
import { computeBuildable, type Buildable } from './buildable';
import {
  aisleFrontage,
  junctionSpan,
  analyze,
  findDeadEnds,
  turnaroundRect,
  turningSectors,
  usableRanges,
  type GraphAnalysis,
} from './circulation';
import {
  createConnectorContext,
  routeBetween,
  routeEntrance,
  type Connector,
  type ConnectorContext,
} from './connectors';
import { buildGraph, type GEdge, type Graph, type NetAisle, type NetEntrance } from './graph';
import { intersectIntervals, mergeIntervals, type Interval } from './intervals';
import { ONE_WAY_CAUSE_MESSAGE, type ExclusionCause } from './exclusion';
import { aisleRects, computeMetrics, layoutWarnings } from './metrics';
import {
  effectiveCrossMode,
  boundIslandCount,
  fastIslandCount,
  frameIsland,
  layoutRow,
  redirectFrame,
  rowStalls,
  type IslandFrame,
  type PackedAisle,
  type PackedStall,
  type RowLayout,
} from './packer';
import type { AisleDir } from './modules';
import { findOrientations, type OrientationOutcome } from './orientation';
import { candidateId, layoutPivot, type LayoutInput } from './pipeline';
import {
  coefficientOfVariation,
  compareScore,
  scoreVector,
  weightedSecondary,
  type Secondary,
} from './scoring';
import type { Seg } from './visibility';
import { countCrossings, pathLength, walkPath } from './walk';

export interface EvalContext {
  input: LayoutInput;
  std: Standards;
  weights: ScoringWeights;
  buildable: Buildable;
  pivot: Vec2;
  entrancePoints: Vec2[];
  connectors: ConnectorContext;
  /** 歩行距離の目的地：建物の入口。建物がなければ最初の出入口の中点 */
  walkTarget: Vec2 | null;
  buildingRing: Ring | null;
  /** 建物の正面の辺の中点と外向きの法線（Q13-7） */
  front: { point: Vec2; normal: Vec2 } | null;
  siteAreaM2: number;
  /** 敷地の重心（建物も出入口もないときの、車いす使用者用区画を寄せる先） */
  siteCentroid: Vec2;
}

export function createEvalContext(
  input: LayoutInput,
  std: Standards,
  weights: ScoringWeights = SCORING,
  buildable: Buildable = computeBuildable(input, std),
): EvalContext {
  const ring = input.site.boundary.outer;
  const connectors = createConnectorContext(buildable.free, ring, input.entrances, std);
  const entrancePoints = connectors.entrances.map((e) => e.geom.center);
  const b = input.building;
  return {
    input,
    std,
    weights,
    buildable,
    pivot: layoutPivot(input.site),
    entrancePoints,
    connectors,
    walkTarget: b ? buildingEntrancePoint(b) : (entrancePoints[0] ?? null),
    buildingRing: b ? buildingRing(b) : null,
    front: b
      ? { point: buildingSideMidpoint(b, 'front'), normal: buildingSideNormal(b, 'front') }
      : null,
    siteAreaM2: polygonArea(input.site.boundary),
    siteCentroid: ringCentroid(ring),
  };
}

/** 配置直後の台数（島ごとの和。探索で完全評価する順番に使う。C2） */
export function fastCount(ctx: EvalContext, params: CandidateParams): number {
  const opts = { pivot: ctx.pivot, entrancePoints: ctx.entrancePoints };
  let n = 0;
  for (const is of ctx.buildable.islands) n += fastIslandCount(is, params, ctx.std, opts);
  return n;
}

/** 完全評価の台数の上限（島ごとの和。探索の枝刈りに使う。DECISIONS M5-Q2-2） */
export function boundCount(ctx: EvalContext, params: CandidateParams): number {
  const opts = { pivot: ctx.pivot, entrancePoints: ctx.entrancePoints };
  let n = 0;
  for (const is of ctx.buildable.islands) n += boundIslandCount(is, params, ctx.std, opts);
  return n;
}

export interface Evaluation {
  result: LayoutResult;
  /** 探索の結果から除く理由（7.7 の 1、Q11）。null なら有効な案 */
  excluded: Extract<WarningCode, 'ONE_WAY_UNSOLVABLE' | 'ACCESSIBLE_SHORTFALL'> | null;
  /** 除外の原因の内訳（excluded が null なら null） */
  cause: ExclusionCause | null;
  secondary: Secondary;
  /** 完全評価の台数の上限（boundCount。この評価の台数はこれを超えない） */
  bound: number;
}

const fmt = (x: number, digits = 1): string =>
  x.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function segsOf(aisles: readonly { centerline: Vec2[] }[]): Seg[] {
  const out: Seg[] = [];
  for (const a of aisles) {
    for (let i = 0; i + 1 < a.centerline.length; i++) {
      out.push({ a: a.centerline[i] as Vec2, b: a.centerline[i + 1] as Vec2 });
    }
  }
  return out;
}

function connectorAisle(c: Connector): Aisle {
  return {
    id: c.id,
    kind: 'connector',
    centerline: c.path,
    widthM: c.widthM,
    oneWay: c.oneWay,
    ...(c.direction !== undefined ? { direction: c.direction } : {}),
  };
}

function toNet(a: PackedAisle | Aisle): NetAisle {
  return {
    id: 'key' in a ? a.key : a.id,
    kind: a.kind,
    pts: a.centerline,
    widthM: a.widthM,
    oneWay: a.oneWay,
    ...(a.direction !== undefined ? { direction: a.direction } : {}),
  };
}

/** 中心線に沿った長さ s の位置 */
function sOnLine(line: readonly Vec2[], p: Vec2): number {
  const a = line[0] as Vec2;
  const b = line[line.length - 1] as Vec2;
  return dot(sub(p, a), normalize(sub(b, a)));
}

function pointAtS(line: readonly Vec2[], s: number): Vec2 {
  const a = line[0] as Vec2;
  const b = line[line.length - 1] as Vec2;
  return add(a, scale(normalize(sub(b, a)), s));
}

const BIG = 1e9;

interface Attempt {
  firstDir: 1 | -1;
  frames: IslandFrame[];
  layouts: RowLayout[][];
  rowCache: PackedStall[][][];
  aisles: Aisle[];
  connectors: Connector[];
  turnarounds: Ring[];
  cornerCuts: Ring[];
  deadEndCount: number;
  oneWayFail: boolean;
  /** つながっている島の主車路のうち、一方通行のために通れない長さ [m]（切れ端を除く） */
  unservedM: number;
  /** 向きに関係なく出入口からつながらないため除いた主車路の数（DECISIONS P6） */
  disconnectedMains: number;
  warnings: Warning[];
  rejected: number;
  accessibleShortfall: { need: number; have: number } | null;
}

function islandWorld(ctx: EvalContext): PolygonM[] {
  return ctx.buildable.islands;
}

/** 車路の網：島ごとの枠（列・車路）とコネクタ。一方通行の向きは枠の車路が持つ */
interface Network {
  firstDir: 1 | -1;
  frames: IslandFrame[];
  connectors: Connector[];
  entranceNodes: NetEntrance[];
  hasEntrances: boolean;
  warnings: Warning[];
}

/** 1・2：列モジュールを並べ、コネクタを通す（一方通行の向きは交互。firstDir から） */
function buildNetwork(ctx: EvalContext, params: CandidateParams, firstDir: 1 | -1): Network {
  const { std } = ctx;
  const opts = { pivot: ctx.pivot, entrancePoints: ctx.entrancePoints, firstDir };
  const frames = ctx.buildable.islands.map((is, i) => frameIsland(is, `i${i}`, params, std, opts));
  const packed = frames.flatMap((f) => f.aisles);
  const warnings: Warning[] = [];

  // 2. コネクタ
  const infos = ctx.connectors.entrances;
  const hasEntrances = infos.length > 0;
  const connectors: Connector[] = [];
  const entranceNodes: NetEntrance[] = [];
  if (hasEntrances && packed.length > 0) {
    const all = segsOf(packed);
    infos.forEach((info, k) => {
      const c = routeEntrance(ctx.connectors, info, all);
      if (c) {
        connectors.push(c);
        entranceNodes.push({ p: c.path[0] as Vec2, entry: info.entry, exit: info.exit });
      } else {
        warnings.push({
          code: 'ENTRANCE_UNCONNECTED',
          severity: 'warn',
          message: `出入口 ${k + 1} から車路まで、幅 ${fmt(std.legalMinAisle.oneWay)} m 以上の通路を通せません。`,
          targetIds: [info.entrance.id],
        });
      }
    });
  }
  const net: Network = { firstDir, frames, connectors, entranceNodes, hasEntrances, warnings };

  // 島どうしをつなぐ
  if (hasEntrances && frames.length > 1) {
    for (let iter = 0; iter < frames.length; iter++) {
      const { g, an, reachedIslands } = networkGraph(net);
      const reached = reachedIslands();
      if (reached.size === 0) break;
      const unreached = frames
        .map((f, i) => ({ f, i }))
        .filter(({ f, i }) => f.aisles.length > 0 && !reached.has(i));
      if (unreached.length === 0) break;
      const sources: Seg[] = [];
      g.edges.forEach((e, i) => {
        if (an.usable[i]) {
          sources.push({ a: (g.nodes[e.a] as { p: Vec2 }).p, b: (g.nodes[e.b] as { p: Vec2 }).p });
        }
      });
      let added = false;
      for (const { f, i } of unreached) {
        const c = routeBetween(ctx.connectors, `cn-i${i}`, sources, segsOf(f.aisles));
        if (c) {
          connectors.push(c);
          added = true;
          break;
        }
      }
      if (!added) break;
    }
  }
  return net;
}

/** 網の一方通行の向きを変える（形とコネクタはそのまま） */
function redirectNetwork(net: Network, dirs: ReadonlyMap<string, AisleDir>): Network {
  return { ...net, frames: net.frames.map((f) => redirectFrame(f, dirs)) };
}

/** 網のグラフと、通れる区間 */
function networkGraph(net: Network): {
  g: Graph;
  an: GraphAnalysis;
  packed: PackedAisle[];
  islandOf: Map<string, number>;
  reachedIslands: () => Set<number>;
} {
  const packed = net.frames.flatMap((f) => f.aisles);
  const islandOf = new Map<string, number>();
  net.frames.forEach((f, i) => f.aisles.forEach((a) => islandOf.set(a.key, i)));
  const g = buildGraph(
    [...packed.map(toNet), ...net.connectors.map((c) => toNet(connectorAisle(c)))],
    net.entranceNodes,
  );
  const an = analyze(g, !net.hasEntrances);
  const reachedIslands = (): Set<number> => {
    const s = new Set<number>();
    g.edges.forEach((e, i) => {
      if (!an.usable[i]) return;
      const isl = islandOf.get(e.aisleId);
      if (isl !== undefined) s.add(isl);
    });
    return s;
  };
  return { g, an, packed, islandOf, reachedIslands };
}

/** 島・車路のキーを番号の順にくらべる（i0-a2-1 < i0-a10-0） */
const keyOrder = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/**
 * 網全体から一方通行の向き付けを探す（DECISIONS M4-Q1）。
 * 向きを選べるのは一方通行の主車路・横断車路。コネクタの向きはそのまま
 */
function orientationsFor(net: Network): OrientationOutcome {
  const { g, an } = networkGraph(net);
  const units = new Map<string, AisleDir>();
  const primary = new Set<string>();
  for (const f of net.frames) {
    for (const a of f.aisles) {
      if (!a.oneWay || a.direction === undefined) continue;
      units.set(a.key, a.direction);
      if (a.kind === 'main') primary.add(a.key);
    }
  }
  if (units.size === 0) return { kind: 'infeasible', reason: 'no-core' };
  return findOrientations(
    { graph: g, stub: an.stub, units, primary, order: keyOrder },
    {
      maxSolutions: CIRCULATION.orientationMaxSolutions,
      maxSteps: CIRCULATION.orientationMaxSteps,
    },
  );
}

/**
 * 成立の判定から外した細片の主車路（DECISIONS M4-Q1-5：切れ端だけのもの、交わる車路の帯の外の長さが
 * 区画 1 台の幅 P に満たないもの）と、そのうち出力に残す範囲。ほかの車路と交わる点が 2 つ以上なら、
 * そのあいだを両端で交わる車路の帯の外の縁まで残し、1 つ以下なら null（描かない）。
 * 区画の面していない細片を車路として描くと、行き止まりの短い車路と、流れに合わない向きの矢印に
 * 見えるため（DECISIONS M5-Q1-2）。区画が面しているものは、呼び出し側で細片から外す
 */
function fragmentSpans(
  g: Graph,
  an: { stub: readonly boolean[] },
  frames: readonly IslandFrame[],
): Map<string, Interval | null> {
  const inGraph = new Set<string>();
  const nonStub = new Map<string, number>();
  g.edges.forEach((e, i) => {
    if (e.kind !== 'main') return;
    inGraph.add(e.aisleId);
    if (!an.stub[i]) nonStub.set(e.aisleId, (nonStub.get(e.aisleId) ?? 0) + e.len);
  });
  const out = new Map<string, Interval | null>();
  for (const f of frames) {
    for (const a of f.aisles) {
      if (a.kind !== 'main' || !inGraph.has(a.key)) continue;
      const t = nonStub.get(a.key) ?? 0;
      if (t > EPS_M && aisleFrontage(g, a.key) >= f.dims.P - EPS_M) continue;
      // 交わる点が 2 つ以上なら、そのあいだを、両端で交わる車路の帯の外の縁まで残す
      const j = junctionSpan(g, a.key);
      out.set(
        a.key,
        j && j.span[1] - j.span[0] > EPS_M
          ? [j.span[0] - j.halfWidth[0], j.span[1] + j.halfWidth[1]]
          : null,
      );
    }
  }
  return out;
}

/** 3〜7：網を調べ、列を詰め直し、行き止まり・回転・車いす使用者用区画を処理する */
function attempt(ctx: EvalContext, params: CandidateParams, net: Network): Attempt {
  const { std } = ctx;
  const { frames, firstDir, hasEntrances } = net;
  const connectors = net.connectors;
  const warnings: Warning[] = [...net.warnings];
  const { g, an, packed, islandOf, reachedIslands } = networkGraph(net);

  // 3. 通れる区間と一方通行の確認
  const ranges = usableRanges(g, an);
  const reached = reachedIslands();
  // 向きを無視して出入口からつながっている島（一方通行のために通れない島も含む）とノード
  const connected = new Set<number>(reached);
  const seen = g.nodes.map((nd) => nd.entrance);
  {
    const queue = seen.flatMap((v, i) => (v ? [i] : []));
    while (queue.length > 0) {
      const u = queue.pop() as number;
      for (const ei of g.adj[u] ?? []) {
        const e = g.edges[ei] as GEdge;
        const isl = islandOf.get(e.aisleId);
        if (isl !== undefined) connected.add(isl);
        const v = e.a === u ? e.b : e.a;
        if (!seen[v]) {
          seen[v] = true;
          queue.push(v);
        }
      }
    }
  }
  // 主車路ごとに、通れる長さ（切れ端を除く）を測る（つながっている島の主車路だけ）
  let oneWayFail = false;
  let unservedM = 0;
  let disconnectedMains = 0;
  if (hasEntrances) {
    const served = new Map<string, number>();
    const total = new Map<string, number>();
    /** 向きを無視して出入口からたどれる主車路 */
    const linked = new Set<string>();
    g.edges.forEach((e, i) => {
      if (e.kind !== 'main' || an.stub[i]) return;
      const isl = islandOf.get(e.aisleId);
      if (isl === undefined || !connected.has(isl)) return;
      total.set(e.aisleId, (total.get(e.aisleId) ?? 0) + e.len);
      if (an.usable[i]) served.set(e.aisleId, (served.get(e.aisleId) ?? 0) + e.len);
      if (seen[e.a] || seen[e.b]) linked.add(e.aisleId);
    });
    // 成立の条件（M0 設計レビュー 5.7・Q11）：出入口からつながる島のすべての主車路に、
    // 入口から入って出口へ抜けられる区間（切れ端を除く）がある
    // ただし、切れ端だけの主車路と、交わる車路の帯の外の長さが区画 1 台の幅 P に満たない主車路
    // （区画を面させられない細片）は除く（DECISIONS M4-Q1）。
    // 向きに関係なく出入口からつながらない主車路は、90° の案と同じく、その車路と区画を除いて
    // 案を残す（DECISIONS P6・案 C）。一方通行が原因で通れないもの（橋・行き止まり）は除外する
    for (const i of connected) {
      const f = frames[i] as IslandFrame;
      for (const a of f.aisles) {
        if (a.kind !== 'main') continue;
        const t = total.get(a.key) ?? 0;
        if (t <= EPS_M) continue;
        if (aisleFrontage(g, a.key) < f.dims.P - EPS_M) continue;
        if (!linked.has(a.key)) {
          disconnectedMains++;
          continue;
        }
        if (params.stallAngleDeg === 90) continue;
        const sv = served.get(a.key) ?? 0;
        if (sv <= EPS_M) oneWayFail = true;
        unservedM += Math.max(0, t - sv);
      }
    }
  }

  // 車路ごとに区画を面させてよい範囲（中心線に沿った長さ s）
  const keepS = new Map<string, Interval[]>();
  if (hasEntrances) {
    for (const a of packed) if (a.kind === 'main') keepS.set(a.key, ranges.get(a.key) ?? []);
  }
  const allowedFor = (f: IslandFrame): Map<string, Interval[]> => {
    const m = new Map<string, Interval[]>();
    for (const a of f.aisles) {
      if (a.kind !== 'main') continue;
      const k = keepS.get(a.key);
      if (k === undefined) continue;
      const x0 = f.toLocal(a.centerline[0] as Vec2).x;
      m.set(
        a.key,
        k.map(([s0, s1]) => [x0 + s0, x0 + s1] as Interval),
      );
    }
    return m;
  };

  // 4. コネクタを障害物にして詰め直す
  const extraWorld: Ring[] = connectors.flatMap((c) =>
    aisleRects({ centerline: c.path, widthM: c.widthM }),
  );
  const layoutAll = (withAllowed = true): RowLayout[][] =>
    frames.map((f) => {
      const local = extraWorld.map((r) => r.map(f.toLocal));
      const allowed = withAllowed ? allowedFor(f) : undefined;
      return f.rows.map((row) => layoutRow(f, row, local, allowed));
    });
  const slotCount = (ls: RowLayout[][]): number =>
    ls.reduce(
      (s, rows) =>
        s + rows.reduce((t, l) => t + l.intervals.reduce((u, ri) => u + ri.slots.length, 0), 0),
      0,
    );
  const generate = (ls: RowLayout[][]): { cache: PackedStall[][][]; rejected: number } => {
    let rejected = 0;
    const cache = ls.map((rows, i) =>
      rows.map((l) => {
        const r = rowStalls(frames[i] as IslandFrame, l);
        rejected += r.rejected;
        return r.stalls;
      }),
    );
    return { cache, rejected };
  };
  const flat = (cache: PackedStall[][][]): PackedStall[] => cache.flat(2);

  let layouts = layoutAll();
  if (hasEntrances) {
    const before = slotCount(layoutAll(false));
    const after = slotCount(layouts);
    const parts: string[] = [];
    if (disconnectedMains > 0) {
      parts.push(`出入口からつながらない主車路 ${disconnectedMains} 本を除きました。`);
    }
    if (before > after) {
      parts.push(
        `出入口から到達できない（または出口へ抜けられない）車路に面した区画 ${before - after} 台を置いていません。`,
      );
    }
    if (parts.length > 0) {
      warnings.push({ code: 'UNREACHABLE_REMOVED', severity: 'info', message: parts.join('') });
    }
    frames.forEach((f, i) => {
      if (f.aisles.length > 0 && !connected.has(i)) {
        warnings.push({
          code: 'ISLAND_UNREACHABLE',
          severity: 'warn',
          message: `配置可能領域の島 ${i + 1} に出入口から到達できないため、区画を置いていません。`,
        });
      }
    });
  }

  // 5. 行き止まり
  const turnarounds: Ring[] = [];
  const deadEnds = findDeadEnds(g, an);
  const D = frames[0]?.dims.D ?? std.stall.standard.l;
  let fixedCount = 0;
  const truncated = new Map<string, Interval>();
  const longOnes = deadEnds.filter((de) => de.length > std.maxDeadEndLengthM + EPS_M);
  if (longOnes.length > 0) {
    const stalls0 = flat(generate(layouts).cache);
    const lines = new Map(packed.map((a) => [a.key, a.centerline]));
    for (const de of longOnes) {
      // 案 A：転回スペース
      let bestA: { rect: Ring; n: number } | null = null;
      for (const side of [1, -1] as const) {
        const rect = turnaroundRect(g, de, side, std.turnaround.lengthM, D);
        if (!rect) continue;
        if (!islandWorld(ctx).some((is) => containsConvexRing(is, rect, EPS_M))) continue;
        const n = stalls0.filter((s) => convexRingsOverlap(s.polygon, rect, EPS_M)).length;
        if (!bestA || n < bestA.n) bestA = { rect, n };
      }
      // 案 B：maxDeadEndLengthM まで短くする（1 本の主車路の中の行き止まりだけ）
      let bestB: { id: string; keep: Interval; n: number } | null = null;
      const es = de.edges.map((i) => g.edges[i] as GEdge);
      const id = es[0]?.aisleId;
      const line = id !== undefined ? lines.get(id) : undefined;
      if (id !== undefined && line && es.every((e) => e.aisleId === id && e.kind === 'main')) {
        const first = es[0] as GEdge;
        const last = es[es.length - 1] as GEdge;
        const sLeaf = first.a === de.leaf ? first.s0 : first.s1;
        const sBranch = last.a === de.branchNode ? last.s0 : last.s1;
        const sign = sLeaf > sBranch ? 1 : -1;
        const sCut = sBranch + sign * std.maxDeadEndLengthM;
        const keep: Interval = sign > 0 ? [-BIG, sCut] : [sCut, BIG];
        const n = stalls0.filter((s) => {
          if (s.aisleKey !== id) return false;
          const mid = scale(add(s.front[0], s.front[1]), 0.5);
          const sm = sOnLine(line, mid);
          return sign > 0 ? sm > sCut : sm < sCut;
        }).length;
        bestB = { id, keep, n };
      }
      if (bestA && (!bestB || bestA.n <= bestB.n)) {
        extraWorld.push(bestA.rect);
        turnarounds.push(bestA.rect);
        fixedCount++;
      } else if (bestB) {
        const prev = truncated.get(bestB.id);
        const keep: Interval = prev
          ? [Math.max(prev[0], bestB.keep[0]), Math.min(prev[1], bestB.keep[1])]
          : bestB.keep;
        truncated.set(bestB.id, keep);
        const k = keepS.get(bestB.id);
        keepS.set(bestB.id, intersectIntervals(mergeIntervals(k ?? [[-BIG, BIG]]), [keep]));
        fixedCount++;
      }
    }
    if (fixedCount > 0) {
      warnings.push({
        code: 'DEAD_END_FIXED',
        severity: 'info',
        message: `長さが ${fmt(std.maxDeadEndLengthM, 0)} m を超える行き止まり ${fixedCount} か所に、転回スペースを置くか、車路を短くしました。`,
      });
    }
    layouts = layoutAll();
  }

  // 6. 回転の検証（隅切り）
  const cornerCuts: Ring[] = [];
  const sectors = turningSectors(g, an, std);
  if (sectors.length > 0) {
    const stalls1 = flat(generate(layouts).cache);
    let cuts = 0;
    for (const sec of sectors) {
      const hit = stalls1.some((s) =>
        sec.pieces.some((pc) => convexRingsOverlap(s.polygon, pc, EPS_M)),
      );
      if (!hit) continue;
      extraWorld.push(...sec.pieces);
      cornerCuts.push(sec.outline);
      cuts++;
    }
    if (cuts > 0) {
      warnings.push({
        code: 'TURNING_CUT',
        severity: 'info',
        message: `車の回転に必要な隅切りを ${cuts} か所に入れ、重なる区画を削除しました（外側半径 ${fmt(std.minTurningRadiusM)} m）。`,
      });
      layouts = layoutAll();
    }
  }

  // 7. 車いす使用者用区画（その前後に、軽自動車の区画を上限の割合までにする）
  const { cache: rowCache, rejected } = generate(layouts);
  capKeiStalls(rowCache, std.keiRatioDefault);
  const bands = [
    ...packed.flatMap((a) => aisleRects(a)),
    ...connectors.flatMap((c) => aisleRects({ centerline: c.path, widthM: c.widthM })),
  ];
  // 車いす使用者用区画を寄せる先：建物の入口（なければ最初の出入口、それもなければ敷地の重心）
  const target = ctx.walkTarget ?? ctx.siteCentroid;
  const metric = (s: PackedStall): { crosses: number; walk: number } => {
    const mid = scale(add(s.front[0], s.front[1]), 0.5);
    if (!ctx.walkTarget) return { crosses: 0, walk: distance(mid, target) };
    const path = walkPath(mid, target, ctx.buildingRing);
    return {
      crosses: countCrossings([ringCentroid(s.polygon), ...path.slice(1)], bands),
      walk: pathLength(path),
    };
  };
  let shortfall: { need: number; have: number } | null = null;
  {
    const rule = std.accessibleCountRule;
    const cap =
      CIRCULATION.accessibleMaxIterations + requiredAccessible(flat(rowCache).length, rule);
    for (let iter = 0; iter <= cap; iter++) {
      const refs: Array<{ s: PackedStall; i: number; r: number }> = [];
      rowCache.forEach((rows, i) =>
        rows.forEach((list, r) => list.forEach((s) => refs.push({ s, i, r }))),
      );
      const need = requiredAccessible(refs.length, rule);
      const accs = refs.filter((x) => x.s.kind === 'accessible');
      const have = accs.length;
      if (have === need) {
        shortfall = null;
        break;
      }
      shortfall = have < need ? { need, have } : null;
      if (iter === cap) break;
      if (have > need) {
        // 必要数が減った：歩行距離の最も長いものを戻す
        const far = accs.map((x) => ({ x, m: metric(x.s) })).sort((p, q) => q.m.walk - p.m.walk)[0];
        if (!far) break;
        const lay = (layouts[far.x.i] as RowLayout[])[far.x.r] as RowLayout;
        revertSlot(lay, far.x.s.slot.interval, far.x.s.slot.index);
        (rowCache[far.x.i] as PackedStall[][])[far.x.r] = rowStalls(
          frames[far.x.i] as IslandFrame,
          lay,
        ).stalls;
        continue;
      }
      const cands = refs
        .filter((x) => x.s.kind === 'standard')
        .map((x) => ({ x, m: metric(x.s) }))
        .sort(
          (p, q) => (p.m.crosses > 0 ? 1 : 0) - (q.m.crosses > 0 ? 1 : 0) || p.m.walk - q.m.walk,
        );
      const touched = new Set<string>();
      let changed = 0;
      for (const { x } of cands) {
        if (have + changed >= need) break;
        const key = `${x.i}|${x.r}`;
        if (touched.has(key)) continue;
        const lay = (layouts[x.i] as RowLayout[])[x.r] as RowLayout;
        if (
          convertSlot(frames[x.i] as IslandFrame, lay, x.s.slot.interval, x.s.slot.index, target)
        ) {
          touched.add(key);
          changed++;
          (rowCache[x.i] as PackedStall[][])[x.r] = rowStalls(
            frames[x.i] as IslandFrame,
            lay,
          ).stalls;
        }
      }
      if (changed === 0) break;
    }
  }
  capKeiStalls(rowCache, std.keiRatioDefault);
  if (shortfall) {
    warnings.push({
      code: 'ACCESSIBLE_SHORTFALL',
      severity: 'warn',
      message: `車いす使用者用区画が必要数 ${shortfall.need} 台に対して ${shortfall.have} 台しか置けません。`,
    });
  }

  // 出力する車路：通れるものだけ（短くしたものは中心線も短くする）。
  // 細片の主車路は、ほかの車路と交わる点のあいだ（両端は交わる車路の帯の外の縁まで）だけを残す
  // （行き止まりの細片は描かない）。ただし、区画が面している主車路は細片として扱わない
  // （区画の前の車路を消さない）
  const fragments = fragmentSpans(g, an, frames);
  const faced = new Set(flat(rowCache).map((s) => s.aisleKey));
  const aisles: Aisle[] = [];
  for (const a of packed) {
    if (hasEntrances && (ranges.get(a.key)?.length ?? 0) === 0) continue;
    const len = distance(a.centerline[0] as Vec2, a.centerline[1] as Vec2);
    let keep: Interval = [0, len];
    const t = truncated.get(a.key);
    if (t) keep = [Math.max(keep[0], t[0]), Math.min(keep[1], t[1])];
    const span = faced.has(a.key) ? undefined : fragments.get(a.key);
    if (span !== undefined) {
      if (span === null) continue;
      keep = [Math.max(keep[0], span[0]), Math.min(keep[1], span[1])];
    }
    if (keep[1] - keep[0] <= EPS_M) continue;
    const centerline =
      keep[0] <= EPS_M && keep[1] >= len - EPS_M
        ? a.centerline
        : [pointAtS(a.centerline, keep[0]), pointAtS(a.centerline, keep[1])];
    aisles.push({
      id: a.key,
      kind: a.kind,
      centerline,
      widthM: a.widthM,
      oneWay: a.oneWay,
      ...(a.direction !== undefined ? { direction: a.direction } : {}),
    });
  }

  return {
    firstDir,
    frames,
    layouts,
    rowCache,
    aisles,
    connectors,
    turnarounds,
    cornerCuts,
    deadEndCount: deadEnds.length,
    oneWayFail,
    unservedM,
    disconnectedMains,
    warnings,
    rejected,
    accessibleShortfall: shortfall,
  };
}

function connectorWarnings(connectors: readonly Connector[], std: Standards): Warning[] {
  const out: Warning[] = [];
  const narrowed = connectors.filter((c) => c.narrowed);
  if (narrowed.length > 0) {
    const w = Math.min(...narrowed.map((c) => c.widthM));
    out.push({
      code: 'CONNECTOR_NARROWED',
      severity: 'warn',
      message: `通路（コネクタ）を、設定の幅 ${fmt(std.connectorWidthM)} m では通せないため、${fmt(w)} m まで狭めました（${narrowed.length} 本）。`,
      targetIds: narrowed.map((c) => c.id),
    });
  }
  // 入口と出口の車が同じ狭い通路を使う（DECISIONS Q7）
  const min2 = std.legalMinAisle.twoWay;
  const shared = new Set<string>();
  for (const c of connectors) if (!c.oneWay && c.widthM < min2 - 1e-9) shared.add(c.id);
  const oneWays = connectors.filter((c) => c.oneWay);
  for (let i = 0; i < oneWays.length; i++) {
    for (let j = i + 1; j < oneWays.length; j++) {
      const a = oneWays[i] as Connector;
      const b = oneWays[j] as Connector;
      if (a.direction === b.direction) continue;
      if (Math.min(a.widthM, b.widthM) >= min2 - 1e-9) continue;
      const ra = aisleRects({ centerline: a.path, widthM: a.widthM });
      const rb = aisleRects({ centerline: b.path, widthM: b.widthM });
      if (ra.some((p) => rb.some((q) => convexRingsOverlap(p, q, 0.01)))) {
        shared.add(a.id);
        shared.add(b.id);
      }
    }
  }
  if (shared.size > 0) {
    out.push({
      code: 'SHARED_PASSAGE_NARROW',
      severity: 'warn',
      message: `入口と出口の車が同じ通路を使いますが、幅が両面通行の法定最小値 ${fmt(min2)} m 未満です。`,
      targetIds: [...shared],
    });
  }
  return out;
}

/** 網の形と一方通行の向き（同じ網を 2 回評価しないため） */
function networkSignature(net: Network): string {
  const r = (v: number): number => Math.round(v * 1000);
  return net.frames
    .map((f) =>
      f.aisles
        .map(
          (a) =>
            `${a.key}:${a.centerline.map((p) => `${r(p.x)},${r(p.y)}`).join(' ')}:${a.direction ?? 0}`,
        )
        .join(';'),
    )
    .join('|');
}

/** 試した案の順位（小さいほど良い）：除外されるもの（一方通行・車いす使用者用区画の不足）は後ろ */
const attemptRank = (a: Attempt): number => (a.oneWayFail ? 2 : a.accessibleShortfall ? 1 : 0);

/**
 * 1 つの候補を完全に評価する。軽自動車の区画の上限の割合が 0 より大きいときは、軽を使わない評価とも比べる
 * （DECISIONS P8）
 */
export function evaluateCandidate(ctx: EvalContext, params: CandidateParams): Evaluation {
  const ev = evaluateOnce(ctx, params);
  if (ctx.std.keiRatioDefault <= 0) return ev;
  // 軽自動車の区画を使う案は、列の配置（動的計画法）の時点では台数が多くても、コネクタ・転回・
  // 車いす使用者用区画の処理と上限の割合（capKeiStalls）のあとで、軽を使わない案より少なくなることがある。
  // 軽を使わない案も評価して、良いほうを採る（上限を 0 より大きくしても、候補ごとの台数は減らない）。
  // 軽を使わない案の台数は、その上限（boundCount）を超えないので、それに届いていれば評価しない（性能のため）
  const noKei = withoutKei(ctx);
  if (ev.excluded === null && ev.result.metrics.total >= boundCount(noKei, params)) return ev;
  const alt = evaluateOnce(noKei, params);
  const rank = (e: Evaluation): number =>
    e.excluded === 'ONE_WAY_UNSOLVABLE' ? 2 : e.excluded !== null ? 1 : 0;
  const d = rank(alt) - rank(ev) || compareScore(alt.result.scoreVector, ev.result.scoreVector);
  // 軽を使う上限は、軽を使わない上限以上（軽を使わない並べ方も含めて数えるので）
  return d < 0 ? { ...alt, bound: ev.bound } : ev;
}

/** 軽自動車の区画を置かない評価の文脈（基準値の上限の割合だけを 0 にしたもの） */
const noKeiContexts = new WeakMap<EvalContext, EvalContext>();
function withoutKei(ctx: EvalContext): EvalContext {
  let c = noKeiContexts.get(ctx);
  if (!c) {
    c = { ...ctx, std: { ...ctx.std, keiRatioDefault: 0 } };
    noKeiContexts.set(ctx, c);
  }
  return c;
}

/**
 * 1 つの候補を、基準値のとおりに完全に評価する。
 *
 * 角度付きの案（一方通行）は、交互の向きの案に加えて、網全体から探した強連結な向き付け
 * （orientation.ts。最大 CIRCULATION.orientationMaxSolutions 通り）を評価し、評価関数で良いものを採る。
 * 交互の向きで通れない主車路が残るときは、従来どおり交互の向きを反転した網（とその向き付け）も試す
 * （DECISIONS M4-Q1）
 */
function evaluateOnce(ctx: EvalContext, params: CandidateParams): Evaluation {
  const net = buildNetwork(ctx, params, 1);
  const base = attempt(ctx, params, net);
  const atts: Attempt[] = [base];
  /** 交互の向きの網での向き付けの結果（除外の原因の内訳に使う） */
  let baseOutcome: OrientationOutcome | null = null;
  if (params.stallAngleDeg !== 90 && net.hasEntrances) {
    const seen = new Set<string>([networkSignature(net)]);
    const tryNet = (n: Network): Attempt | null => {
      const sig = networkSignature(n);
      if (seen.has(sig)) return null;
      seen.add(sig);
      const a = attempt(ctx, params, n);
      atts.push(a);
      return a;
    };
    const tryOrientations = (n: Network): OrientationOutcome => {
      const ori = orientationsFor(n);
      if (ori.kind === 'solutions')
        for (const dirs of ori.solutions) tryNet(redirectNetwork(n, dirs));
      return ori;
    };
    baseOutcome = tryOrientations(net);
    // 交互の向きで通れない主車路（向きに関係なくつながらない主車路を含む）が残るときは、従来どおり
    // 交互の向きを反転した網も作る。列の並べ方（planStrips）は向きで変わるので、形の違う網に
    // なることがある。その網でも向き付けを探す
    if (base.oneWayFail || base.unservedM > EPS_M || base.disconnectedMains > 0) {
      const net2 = buildNetwork(ctx, params, -1);
      tryNet(net2);
      tryOrientations(net2);
    }
  }
  // 順位・台数・行き止まりの数で絞ってから（評価関数の最初の 2 つは許容誤差 0）、残りを評価して比べる
  const key = (a: Attempt): [number, number, number] => [
    attemptRank(a),
    -a.rowCache.flat(2).length,
    a.deadEndCount,
  ];
  const cmpKey = (x: readonly number[], y: readonly number[]): number =>
    (x[0] as number) - (y[0] as number) ||
    (x[1] as number) - (y[1] as number) ||
    (x[2] as number) - (y[2] as number);
  const keys = atts.map(key);
  const bestKey = keys.reduce((b, k) => (cmpKey(k, b) < 0 ? k : b));
  const oneWayUnsolvable = atts.every((a) => a.oneWayFail);
  const oneWayCause = oneWayUnsolvable ? oneWayCauseOf(baseOutcome) : null;
  let best: Evaluation | null = null;
  atts.forEach((a, i) => {
    if (cmpKey(keys[i] as number[], bestKey) !== 0) return;
    const ev = finalize(ctx, params, a, oneWayCause);
    if (!best || compareScore(ev.result.scoreVector, best.result.scoreVector) < 0) best = ev;
  });
  return best ?? finalize(ctx, params, base, oneWayCause);
}

/**
 * 一方通行が成り立たない原因（交互の向きの網での向き付けの結果から）。
 * 向き付けが見つかっても通れない主車路が残るのは、その主車路が行き止まりの枝にある（核の外）とき
 */
function oneWayCauseOf(o: OrientationOutcome | null): ExclusionCause {
  if (!o) return 'oneWayDeadEnd';
  if (o.kind === 'exhausted') return 'oneWaySearchLimit';
  if (o.kind === 'infeasible') {
    if (o.reason === 'bridge') return 'oneWayBridge';
    if (o.reason === 'not-strong') return 'oneWayFixedEntrance';
  }
  return 'oneWayDeadEnd';
}

/**
 * 軽自動車の区画を上限の割合（DECISIONS Q3）までにする。列の配置（動的計画法）では上限を守っているが、
 * コネクタ・行き止まり・車いす使用者用区画の処理で標準の区画が減ると、割合が上限を超えることがある。
 * そのときは、後ろの列の軽の区画から除く（rowCache を書き換える）
 */
export function capKeiStalls(rowCache: PackedStall[][][], ratio: number): void {
  let total = 0;
  let kei = 0;
  for (const rows of rowCache)
    for (const list of rows)
      for (const s of list) {
        total++;
        if (s.kind === 'kei') kei++;
      }
  let excess = 0;
  while (kei - excess > ratio * (total - excess) + 1e-9) excess++;
  for (let i = rowCache.length - 1; i >= 0 && excess > 0; i--) {
    const rows = rowCache[i] as PackedStall[][];
    for (let r = rows.length - 1; r >= 0 && excess > 0; r--) {
      const list = rows[r] as PackedStall[];
      const keep: PackedStall[] = [];
      for (let j = list.length - 1; j >= 0; j--) {
        const s = list[j] as PackedStall;
        if (excess > 0 && s.kind === 'kei') excess--;
        else keep.push(s);
      }
      rows[r] = keep.reverse();
    }
  }
}

/** 8：区画の番号・集計・警告・評価 */
function finalize(
  ctx: EvalContext,
  params: CandidateParams,
  att: Attempt,
  /** 一方通行が成り立たない原因（成り立てば null） */
  oneWayCause: ExclusionCause | null,
): Evaluation {
  const { std, input } = ctx;

  // 区画に通し番号（島・列・列の中の順）
  const stalls: Stall[] = [];
  const rowCounts: number[] = [];
  att.rowCache.forEach((rows) =>
    rows.forEach((list) => {
      rowCounts.push(list.length);
      for (const s of list) {
        const n = stalls.length + 1;
        stalls.push({
          id: `s${n}`,
          kind: s.kind,
          polygon: s.polygon,
          angleDeg: s.angleDeg,
          aisleId: s.aisleKey,
          rowId: s.rowKey,
          number: n,
          locked: false,
        });
      }
    }),
  );
  const packedStalls = att.rowCache.flat(2);
  const connectors = att.connectors.map(connectorAisle);

  const metrics = computeMetrics({
    site: input.site,
    building: input.building,
    stalls,
    aisles: att.aisles,
    connectors,
  });

  // 歩行距離・正面側の割合・車路の横断
  const target = ctx.walkTarget;
  const bands = [...att.aisles, ...connectors].flatMap(aisleRects);
  let sumWalk = 0;
  let maxWalk = 0;
  let front = 0;
  let accCross = 0;
  let accN = 0;
  packedStalls.forEach((s, i) => {
    const st = stalls[i] as Stall;
    if (target && input.building) {
      const mid = scale(add(s.front[0], s.front[1]), 0.5);
      const path = walkPath(mid, target, ctx.buildingRing);
      const L = pathLength(path);
      sumWalk += L;
      if (L > maxWalk) maxWalk = L;
      if (st.kind === 'accessible') {
        accCross += countCrossings([ringCentroid(st.polygon), ...path.slice(1)], bands);
        accN++;
      }
    }
    if (ctx.front && dot(sub(ringCentroid(st.polygon), ctx.front.point), ctx.front.normal) > 0)
      front++;
  });
  metrics.deadEndCount = att.deadEndCount;
  metrics.maxWalkToEntranceM = maxWalk;
  const secondary: Secondary = {
    meanWalkM: stalls.length > 0 ? sumWalk / stalls.length : 0,
    frontRatio: stalls.length > 0 && ctx.front ? front / stalls.length : 0,
    rowCv: coefficientOfVariation(rowCounts),
    accessibleCrossings: accN > 0 ? accCross / accN : 0,
  };
  const weighted = weightedSecondary(secondary, ctx.siteAreaM2, ctx.weights);

  const warnings: Warning[] = [
    ...layoutWarnings(metrics, [...att.aisles, ...connectors], input.feeCharged, std),
    ...connectorWarnings(att.connectors, std),
    ...att.warnings,
  ];
  let excluded: Evaluation['excluded'] = null;
  let cause: ExclusionCause | null = null;
  if (oneWayCause) {
    excluded = 'ONE_WAY_UNSOLVABLE';
    cause = oneWayCause;
    warnings.push({
      code: 'ONE_WAY_UNSOLVABLE',
      severity: 'warn',
      message: ONE_WAY_CAUSE_MESSAGE[oneWayCause === 'accessible' ? 'oneWayDeadEnd' : oneWayCause],
    });
  } else if (att.accessibleShortfall) {
    excluded = 'ACCESSIBLE_SHORTFALL';
    cause = 'accessible';
  }

  return {
    excluded,
    cause,
    secondary,
    bound: boundCount(ctx, params),
    result: {
      id: candidateId(params),
      stalls,
      aisles: att.aisles,
      connectors,
      axisDeg: params.axisDeg,
      offsetM: params.offsetM,
      stallAngleDeg: params.stallAngleDeg,
      crossAisleMode: effectiveCrossMode(params),
      turnarounds: att.turnarounds,
      cornerCuts: att.cornerCuts,
      metrics,
      warnings,
      scoreVector: scoreVector(metrics.total, metrics.deadEndCount, weighted),
      score: metrics.total,
    },
  };
}

/**
 * 探索（仕様 7.4、設計書 §5.10）。粗い探索 → 細かい探索 → 完全評価 → 上位 3 案。
 *
 * この関数自体は純粋な手順で、候補の評価は Evaluator に任せる（ブラウザでは Worker のプール、
 * テストとベンチマークでは同じスレッドでの評価）。React・DOM・Worker には依存しない。
 *
 * 枝刈り（承認済みの変更 C2）：
 *   - 駐車角度の単位：面積(A) ÷ 1 台あたりの理論最小面積 が暫定 3 位の台数を下回れば、その角度を飛ばす
 *   - 候補の単位：配置直後の台数（完全評価の台数の上限）が暫定 3 位の台数を下回れば、完全評価を飛ばす
 *   暫定 3 位は「軸の角度が互いに 10° 以上違う」条件で選んだ 3 位（多様性の条件を満たす 3 位）。
 */

import { SEARCH, type SearchParams } from '../config/search';
import type { Standards } from '../config/standards';
import type {
  Building,
  CandidateParams,
  CrossAisleMode,
  LayoutResult,
  Site,
  StallAngle,
} from '../domain/types';
import { buildingAxes } from '../domain/building';
import { axisAngleDiffDeg, radToDeg } from '../geo/vec';
import { edgeAxisDeg, normalizeAxisDeg } from './axis';
import { candidateId } from './pipeline';
import { compareScore, selectDiverse } from './scoring';
import { mainAisleSpec, minAreaPerStall, stallDims } from './stallGeometry';

export interface FullEval {
  result: LayoutResult;
  excluded: string | null;
}

export interface Evaluator {
  fast(batch: CandidateParams[]): Promise<number[]>;
  full(batch: CandidateParams[]): Promise<FullEval[]>;
}

export interface SearchProgress {
  phase: 'coarse' | 'refine' | 'full';
  stallAngleDeg: StallAngle;
  /** 0〜1 の目安 */
  fraction: number;
  /** 暫定の上位 3 案 */
  plans: LayoutResult[];
}

export interface SearchResult {
  plans: LayoutResult[];
  /** 配置直後の台数を数えた候補の数 */
  fastCount: number;
  /** 完全評価した候補の数 */
  fullCount: number;
  /** 完全評価して、除外した候補の数（一方通行が成り立たない・車いす使用者用区画が足りない） */
  excludedCount: number;
  /** 枝刈りで飛ばした駐車角度 */
  prunedAngles: StallAngle[];
  elapsedMs: number;
}

export interface SearchOptions {
  stallAngles: readonly StallAngle[];
  concurrency: number;
  params?: SearchParams;
  signal?: AbortSignal;
  onProgress?: (p: SearchProgress) => void;
  /** 配置可能領域の面積（駐車角度の枝刈りに使う） */
  buildableAreaM2: number;
}

export class SearchAborted extends Error {
  constructor() {
    super('探索を中止しました');
    this.name = 'SearchAborted';
  }
}

/**
 * 軸の角度の候補：0〜175° の 5° 刻み、敷地の各辺（道路に接する辺を含む）と建物の辺に平行な角度。
 * 辺の角度を優先し、刻みの角度が辺の角度と angleDedupDeg 以内なら刻みの角度を除く。
 */
export function axisCandidates(
  site: Site,
  building: Building | null,
  p: SearchParams = SEARCH,
): number[] {
  const edges: number[] = [];
  const add = (list: number[], deg: number): void => {
    const d = normalizeAxisDeg(deg);
    if (list.every((x) => axisAngleDiffDeg(x, d) > p.angleDedupDeg)) list.push(d);
  };
  const ring = site.boundary.outer;
  for (let i = 0; i < ring.length; i++) add(edges, edgeAxisDeg(ring, i));
  if (building) {
    const { ux } = buildingAxes(building);
    const a = radToDeg(Math.atan2(ux.y, ux.x));
    add(edges, a);
    add(edges, a + 90);
  }
  const all = [...edges];
  for (let d = 0; d < 180 - 1e-9; d += p.coarseAngleStepDeg) add(all, d);
  return all.sort((x, y) => x - y);
}

/** 開始位置の候補：0 からダブルのモジュールの幅（2D + 車路の幅）未満まで */
export function offsetCandidates(angle: StallAngle, std: Standards, step: number): number[] {
  const module = 2 * stallDims('standard', angle, std).D + mainAisleSpec(angle, std).widthM;
  const out: number[] = [];
  for (let k = 0; k * step < module - 1e-9; k++) out.push(Math.round(k * step * 1000) / 1000);
  return out;
}

export function crossModesFor(angle: StallAngle): CrossAisleMode[] {
  return angle === 90 ? ['none', 'oneEnd', 'both'] : ['both'];
}

/** 並列にタスクを実行する（同時に concurrency 個まで） */
async function pool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      for (;;) {
        if (signal?.aborted) throw new SearchAborted();
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i] as T);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

function chunk<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

interface Scored {
  params: CandidateParams;
  fast: number;
}

export async function runSearch(
  site: Site,
  building: Building | null,
  std: Standards,
  ev: Evaluator,
  opts: SearchOptions,
): Promise<SearchResult> {
  const p = opts.params ?? SEARCH;
  const t0 = Date.now();
  const valid: LayoutResult[] = [];
  let fastCount = 0;
  let fullCount = 0;
  let excludedCount = 0;
  const prunedAngles: StallAngle[] = [];
  const seenFull = new Set<string>();

  const sortedValid = (): LayoutResult[] =>
    [...valid].sort((a, b) => compareScore(a.scoreVector, b.scoreVector));
  const plans = (): LayoutResult[] => selectDiverse(sortedValid(), p.planCount, p.diversityDeg);
  /** 暫定 3 位の台数（3 案そろっていなければ −∞） */
  const threshold = (): number => {
    const top = plans();
    return top.length >= p.planCount
      ? ((top[top.length - 1] as LayoutResult).metrics.total ?? Number.NEGATIVE_INFINITY)
      : Number.NEGATIVE_INFINITY;
  };

  const evalFast = async (cands: CandidateParams[]): Promise<Scored[]> => {
    const res = await pool(
      chunk(cands, p.batchSize),
      opts.concurrency,
      (b) => ev.fast(b),
      opts.signal,
    );
    fastCount += cands.length;
    const flat = res.flat();
    return cands.map((params, i) => ({ params, fast: flat[i] ?? 0 }));
  };

  const axes = axisCandidates(site, building, p);
  const angles = [...opts.stallAngles].sort(
    (a, b) => minAreaPerStall(a, std) - minAreaPerStall(b, std),
  );
  const nAngles = angles.length;

  for (const [ai, angle] of angles.entries()) {
    const report = (phase: SearchProgress['phase'], f: number): void =>
      opts.onProgress?.({
        phase,
        stallAngleDeg: angle,
        fraction: (ai + f) / nAngles,
        plans: plans(),
      });
    // 駐車角度の枝刈り
    const bound = opts.buildableAreaM2 / minAreaPerStall(angle, std);
    if (bound < threshold()) {
      prunedAngles.push(angle);
      continue;
    }
    const modes = crossModesFor(angle);
    const offsets = offsetCandidates(angle, std, p.coarseOffsetStepM);
    const make = (axisDeg: number, offsetM: number, mode: CrossAisleMode): CandidateParams => ({
      axisDeg,
      offsetM,
      stallAngleDeg: angle,
      crossAisleMode: mode,
    });

    // 粗い探索
    report('coarse', 0);
    const coarse: CandidateParams[] = [];
    for (const a of axes)
      for (const o of offsets) for (const m of modes) coarse.push(make(a, o, m));
    const scored = await evalFast(coarse);

    // 細かい探索：上位の角度の前後
    report('refine', 0.3);
    const bestByAxis = new Map<number, number>();
    for (const s of scored) {
      bestByAxis.set(s.params.axisDeg, Math.max(bestByAxis.get(s.params.axisDeg) ?? 0, s.fast));
    }
    const topAxes = [...bestByAxis.entries()]
      .sort((x, y) => y[1] - x[1] || x[0] - y[0])
      .slice(0, p.refineTopAngles)
      .map(([a]) => a);
    const known = new Set(axes.map((a) => a.toFixed(3)));
    const newAxes: number[] = [];
    for (const a of topAxes) {
      for (
        let d = p.refineAngleStepDeg;
        d <= p.refineAngleRangeDeg + 1e-9;
        d += p.refineAngleStepDeg
      ) {
        for (const x of [a - d, a + d]) {
          const n = normalizeAxisDeg(Math.round(x * 1000) / 1000);
          const k = n.toFixed(3);
          if (!known.has(k)) {
            known.add(k);
            newAxes.push(n);
          }
        }
      }
    }
    const refine: CandidateParams[] = [];
    for (const a of newAxes)
      for (const o of offsets) for (const m of modes) refine.push(make(a, o, m));
    scored.push(...(await evalFast(refine)));

    // 開始位置を細かく：上位の候補の前後
    const byFast = [...scored].sort((x, y) => y.fast - x.fast);
    const seenAxisMode = new Set<string>();
    const tops: Scored[] = [];
    for (const s of byFast) {
      const k = `${s.params.axisDeg}|${s.params.crossAisleMode}`;
      if (seenAxisMode.has(k)) continue;
      seenAxisMode.add(k);
      tops.push(s);
      if (tops.length >= p.refineOffsetTop) break;
    }
    const fine: CandidateParams[] = [];
    for (const s of tops) {
      for (
        let d = p.refineOffsetStepM;
        d <= p.refineOffsetRangeM + 1e-9;
        d += p.refineOffsetStepM
      ) {
        for (const o of [s.params.offsetM - d, s.params.offsetM + d]) {
          if (o < -1e-9) continue;
          fine.push({ ...s.params, offsetM: Math.round(o * 1000) / 1000 });
        }
      }
    }
    scored.push(...(await evalFast(fine)));
    report('full', 0.5);

    // 完全評価：軸の角度と横断車路のモードごとに、配置直後の台数が最大の開始位置を 1 つ
    const best = new Map<string, Scored>();
    for (const s of scored) {
      const k = `${s.params.axisDeg.toFixed(3)}|${s.params.crossAisleMode}`;
      const cur = best.get(k);
      if (
        !cur ||
        s.fast > cur.fast ||
        (s.fast === cur.fast && s.params.offsetM < cur.params.offsetM)
      ) {
        best.set(k, s);
      }
    }
    const queue = [...best.values()]
      .filter((s) => s.fast > 0)
      .sort((x, y) => y.fast - x.fast || x.params.axisDeg - y.params.axisDeg);
    let evaluatedHere = 0;
    let qi = 0;
    while (qi < queue.length && evaluatedHere < p.maxFullEvaluations) {
      if (opts.signal?.aborted) throw new SearchAborted();
      const th = threshold();
      // 並列に配る分だけまとめる（暫定 3 位を超えうるものだけ）
      const batches: CandidateParams[][] = [];
      while (batches.length < Math.max(1, opts.concurrency) && qi < queue.length) {
        const b: CandidateParams[] = [];
        while (b.length < p.fullBatchSize && qi < queue.length) {
          const s = queue[qi++] as Scored;
          if (s.fast < th) {
            qi = queue.length; // 並べ替え済みなので、以降もすべて上限が暫定 3 位を下回る
            break;
          }
          const id = candidateId(s.params);
          if (seenFull.has(id)) continue;
          seenFull.add(id);
          b.push(s.params);
        }
        if (b.length > 0) batches.push(b);
      }
      if (batches.length === 0) break;
      const res = await pool(batches, opts.concurrency, (b) => ev.full(b), opts.signal);
      for (const r of res.flat()) {
        fullCount++;
        evaluatedHere++;
        if (r.excluded) excludedCount++;
        else if (r.result.metrics.total > 0) valid.push(r.result);
      }
      report('full', 0.5 + (0.5 * Math.min(qi, queue.length)) / Math.max(1, queue.length));
    }
  }

  return {
    plans: plans(),
    fastCount,
    fullCount,
    excludedCount,
    prunedAngles,
    elapsedMs: Date.now() - t0,
  };
}

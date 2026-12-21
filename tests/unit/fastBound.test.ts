/**
 * 探索の枝刈りに使う、完全評価の台数の上限（DECISIONS M5-Q2-1・M5-Q2-2・M5-Q2-4）の回帰テスト。
 *
 * 反例（プロパティテストで見つかった形）：三角形の敷地 (0,0)・(53.6,40.2)・(0,51.3)、45°・軸 0.7°・
 * 開始位置 10.8m・横断車路なし、出入口は辺 2 の t = 0.22。M5 までの上限（いちばん下の主車路の向き +1・
 * 交互の向きの動的計画法の値）は 20 台だったが、完全評価は 21 台になった。原因は 2 つ：
 *   1. 一方通行の向き付け（M4-Q1）で主車路の向きを変えると区画の傾きが変わり、斜めの辺に沿う列の
 *      台数が増える（同じ帯の並べ方で 20 → 22 台。完全評価はこの網の 21 台を採った）
 *   2. 完全評価は、いちばん下の主車路の向き −1 の並べ方も作る（動的計画法の値 23 台）
 * 上限は、列の台数を両方の傾きの多い方（主車路の区間ごと）で数えた動的計画法の値にする。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { CandidateParams, Entrance } from '../../src/domain/types';
import {
  boundCount,
  createEvalContext,
  evaluateCandidate,
  fastCount,
} from '../../src/layout/evaluate';
import type { LayoutInput } from '../../src/layout/pipeline';
import type { AisleDir } from '../../src/layout/modules';
import { frameIsland, layoutRow, redirectFrame, type IslandFrame } from '../../src/layout/packer';
import { loadFixture } from './fixtureLoader';

const outer = [
  { x: 0, y: 0 },
  { x: 53.6, y: 40.2 },
  { x: 0, y: 51.3 },
];
const edge = 162827342 % outer.length;
const entrances: Entrance[] = [{ id: 'e1', edgeIndex: edge, t: 0.22, widthM: 6, kind: 'both' }];
const input: LayoutInput = {
  site: { ...createSite(outer, 9), roadEdges: [edge] },
  building: null,
  entrances,
  exclusions: [],
  feeCharged: false,
};
const params: CandidateParams = {
  axisDeg: 0.7,
  offsetM: 10.8,
  stallAngleDeg: 45,
  crossAisleMode: 'none',
};

/** 枠の列に置ける区画の数（障害物なし。区間ごとの slot の数） */
function slotCount(frame: IslandFrame): number {
  let n = 0;
  for (const row of frame.rows)
    for (const iv of layoutRow(frame, row).intervals) n += iv.slots.length;
  return n;
}

/** 主車路の向きをすべて反転した枠 */
function flipped(frame: IslandFrame): IslandFrame {
  const dirs = new Map<string, AisleDir>();
  for (const a of frame.aisles) {
    if (a.kind === 'main' && a.direction !== undefined) dirs.set(a.key, a.direction === 1 ? -1 : 1);
  }
  return redirectFrame(frame, dirs);
}

describe('上限の反例（三角形・45°・軸 0.7°・開始位置 10.8m）', () => {
  for (const ratio of [0, 0.1]) {
    it(`軽の上限 ${ratio * 100}%：上限 ≥ 完全評価の台数（21 台）`, () => {
      const std = resolveStandards({ keiRatioDefault: ratio });
      const ctx = createEvalContext(input, std);
      const ev = evaluateCandidate(ctx, params);
      expect(ev.excluded).toBeNull();
      expect(ev.result.metrics.total).toBe(21);
      expect(ev.bound).toBe(boundCount(ctx, params));
      expect(ev.bound).toBeGreaterThanOrEqual(ev.result.metrics.total);
    });
  }

  it('上限は、向き ±1 の並べ方と、主車路の向きを反転した列の台数のどれよりも大きい', () => {
    const ctx = createEvalContext(input, STANDARDS);
    const bound = boundCount(ctx, params);
    // 並べ方の見積り（探索の並べ順に使う）は M5 までの値のまま
    expect(fastCount(ctx, params)).toBe(20);
    const island = ctx.buildable.islands[0];
    if (!island) throw new Error('island');
    const counts: number[] = [];
    for (const firstDir of [1, -1] as const) {
      const frame = frameIsland(island, 'i0', params, STANDARDS, {
        pivot: ctx.pivot,
        entrancePoints: ctx.entrancePoints,
        firstDir,
      });
      counts.push(frame.plan.stalls, slotCount(frame), slotCount(flipped(frame)));
    }
    // M5 までの上限は counts[0]（向き +1 の動的計画法の値）だけだった
    expect(counts[0]).toBe(20);
    expect(Math.max(...counts)).toBeGreaterThan(20);
    for (const c of counts) expect(bound).toBeGreaterThanOrEqual(c);
  });
});

describe('90° では上限は変わらない（区画が傾かないので向きに関係しない）', () => {
  for (const name of ['rect_30x50', 'trapezoid', 'l_shape', 'flag_lot']) {
    it(name, () => {
      const fx = loadFixture(name);
      const ctx = createEvalContext(fx.input, STANDARDS);
      for (const axisDeg of [0, 17, 45, 90, 133]) {
        for (const offsetM of [0, 1.5, 3]) {
          const p: CandidateParams = {
            axisDeg,
            offsetM,
            stallAngleDeg: 90,
            crossAisleMode: 'both',
          };
          const plan = ctx.buildable.islands.reduce(
            (n, is, i) =>
              n +
              frameIsland(is, `i${i}`, p, STANDARDS, {
                pivot: ctx.pivot,
                entrancePoints: ctx.entrancePoints,
              }).plan.stalls,
            0,
          );
          expect(fastCount(ctx, p)).toBe(plan);
          expect(boundCount(ctx, p)).toBe(plan);
        }
      }
    });
  }
});

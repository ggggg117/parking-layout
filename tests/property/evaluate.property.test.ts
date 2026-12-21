/**
 * 1 つの候補の完全評価（layout/evaluate.ts）のプロパティベーステスト（仕様 10.2）。
 * ランダムな凸多角形と星形の凹多角形の敷地に、建物・除外エリア・出入口（0〜2 か所、種類もランダム）・
 * 候補をランダムに与えて、次が常に成り立つことを確かめる。
 *   1. 区画どうしが重ならない（共通部分の面積 < 1e-4 ㎡）
 *   2. すべての区画が配置可能領域の内側にある
 *   3. すべての区画が、いずれかの出入口から到達できる（車路のグラフを、テストの中で別にたどる）
 *   4. 区画と車路（主車路・横断車路・コネクタ）、転回スペース、隅切りが重ならない
 *   5. 車いす使用者用区画の数が必要数以上（足りない案は除外の印が付く）
 *   6. 探索の枝刈りに使う上限（ev.bound）が完全評価の台数以上（DECISIONS M5-Q2-2）
 * 1〜4 の検査は tests/unit/layoutChecks.ts（固定ケースのテストと共有）。
 * 軽自動車の区画の上限の割合（DECISIONS Q3・P8）を変えたときも、1〜4 と、軽の台数が上限以下、
 * 軽の区画が 2.0 × 3.6m を含むこと、配置直後の台数が完全評価の台数以上（探索の枝刈りの上限）、
 * 台数が上限 0（軽なし）の評価より減らないことを確かめる。
 * 回数は既定で 200 回。PROP_RUNS で変えられる（例：PROP_RUNS=2000 npx vitest run tests/property）。
 * 乱数の種は実行ごとに変わる。失敗したときは、種と再現のコマンドがエラーの先頭に出る（tests/property/run.ts）。
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { CandidateParams, Entrance } from '../../src/domain/types';
import { requiredAccessible } from '../../src/layout/accessible';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import { stallFitsKind } from '../../src/layout/edits';
import { checkLayout } from '../unit/layoutChecks';
import { buildingArb, exclusionsArb, setbackArb, siteRing } from './generators';
import { checkProperty } from './run';

const std = resolveStandards();

const paramsArb: fc.Arbitrary<CandidateParams> = fc.record({
  axisDeg: fc.integer({ min: 0, max: 1799 }).map((v) => v / 10),
  offsetM: fc.integer({ min: 0, max: 160 }).map((v) => v / 10),
  stallAngleDeg: fc.constantFrom(90 as const, 60 as const, 45 as const),
  crossAisleMode: fc.constantFrom('none' as const, 'oneEnd' as const, 'both' as const),
});

const entrancesArb = fc.array(
  fc.record({
    edge: fc.nat(),
    t: fc.integer({ min: 0, max: 100 }).map((v) => v / 100),
    kind: fc.constantFrom('both' as const, 'both' as const, 'in' as const, 'out' as const),
  }),
  { minLength: 0, maxLength: 2 },
);

describe('完全評価の性質（仕様 10.2）', () => {
  it('どんな敷地・建物・除外エリア・出入口・候補でも 1〜5 が成り立つ', async () => {
    await checkProperty(
      fc.property(
        siteRing,
        setbackArb,
        buildingArb,
        exclusionsArb,
        paramsArb,
        entrancesArb,
        (outer, setbackM, building, exclusions, params, ents) => {
          const n = outer.length;
          const site = {
            ...createSite(outer, 9),
            setbackM,
            roadEdges: [...new Set(ents.map((e) => e.edge % n))],
          };
          const entrances: Entrance[] = ents.map((e, i) => ({
            id: `e${i + 1}`,
            edgeIndex: e.edge % n,
            t: e.t,
            widthM: 6,
            kind: e.kind,
          }));
          const input = { site, building, entrances, exclusions, feeCharged: false };
          const ctx = createEvalContext(input, std);
          const ev = evaluateCandidate(ctx, params);
          const r = ev.result;
          // 1〜4（tests/unit/layoutChecks.ts）
          expect(checkLayout(r, entrances, ctx.buildable.islands)).toEqual([]);

          // 5. 車いす使用者用区画の数（除外の印がない案は必要数以上。足りない案には印が付く）
          const need = requiredAccessible(r.metrics.total, std.accessibleCountRule);
          if (ev.excluded === null) {
            expect(r.metrics.accessible).toBeGreaterThanOrEqual(need);
          } else if (ev.excluded === 'ACCESSIBLE_SHORTFALL') {
            expect(r.metrics.accessible).toBeLessThan(need);
          }
          expect(r.metrics.total).toBe(r.stalls.length);
          // 6. 探索の枝刈りに使う上限（ev.bound）は、完全評価の台数以上（DECISIONS M5-Q2-2）
          expect(ev.bound).toBeGreaterThanOrEqual(r.metrics.total);
        },
      ),
      { numRuns: Number(process.env.PROP_RUNS ?? 200) },
    );
  }, 600_000);

  it('軽自動車の区画の上限の割合を変えても、1〜4 が成り立ち、軽の台数は上限以下', async () => {
    await checkProperty(
      fc.property(
        siteRing,
        buildingArb,
        paramsArb,
        entrancesArb,
        fc.constantFrom(0.1, 0.25, 0.5, 1),
        (outer, building, params, ents, ratio) => {
          const n = outer.length;
          const site = {
            ...createSite(outer, 9),
            roadEdges: [...new Set(ents.map((e) => e.edge % n))],
          };
          const entrances: Entrance[] = ents.map((e, i) => ({
            id: `e${i + 1}`,
            edgeIndex: e.edge % n,
            t: e.t,
            widthM: 6,
            kind: e.kind,
          }));
          const input = { site, building, entrances, exclusions: [], feeCharged: false };
          const kstd = resolveStandards({ keiRatioDefault: ratio });
          const ctx = createEvalContext(input, kstd);
          const ev = evaluateCandidate(ctx, params);
          const r = ev.result;
          expect(checkLayout(r, entrances, ctx.buildable.islands)).toEqual([]);
          expect(r.metrics.kei).toBeLessThanOrEqual(ratio * r.metrics.total + 1e-9);
          for (const s of r.stalls) expect(stallFitsKind(s.polygon, s.kind, kstd)).toBe(true);
          expect(ev.bound).toBeGreaterThanOrEqual(r.metrics.total);
          // 軽を許しても、候補ごとの台数は軽なし（上限 0）より減らない（除外されない案どうし）
          const base = evaluateCandidate(createEvalContext(input, std), params);
          if (base.excluded === null) {
            expect(ev.excluded).toBeNull();
            expect(r.metrics.total).toBeGreaterThanOrEqual(base.result.metrics.total);
          }
        },
      ),
      { numRuns: Number(process.env.PROP_RUNS ?? 200) },
    );
  }, 600_000);
});

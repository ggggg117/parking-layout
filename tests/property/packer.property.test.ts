/**
 * 1 つの候補での配置（layout/packer.ts）のプロパティベーステスト（fast-check）。
 * ランダムな凸多角形と星形の凹多角形の敷地に、建物・除外エリア・候補（軸の角度、開始位置、
 * 駐車角度、横断車路のモード）をランダムに与えて、次が常に成り立つことを確かめる。
 *   1. 区画どうしが重ならない
 *   2. すべての区画が配置可能領域の内側にある（許容誤差 1mm。C1 の判定）
 *   3. 区画と車路（主車路・横断車路）が重ならない
 *   4. 区画は、面している主車路の帯の縁に前辺で接している
 *   5. 最後の確認で落ちる区画がなく、動的計画法の台数と置いた台数が一致する
 * 一方通行の向きを車路の区間ごとにランダムに変えても（網全体から向きを決めるとき。DECISIONS M4-Q1）、
 * 1〜3 と、区画が面している区間の進行方向へ傾くことが成り立つことも確かめる（既定で 300 回。PROP_RUNS で変えられる）。
 * 仕様 10.2 の「出入口から到達できる」「車いす使用者用区画の数」は tests/property/evaluate.property.test.ts。
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveStandards } from '../../src/config/standards';
import { createSite } from '../../src/domain/project';
import type { CandidateParams, Entrance, Ring } from '../../src/domain/types';
import { entranceGeometry } from '../../src/domain/entrance';
import { containsConvexRing, convexRingsOverlap } from '../../src/geo/polygon';
import { EPS_GEOM_M, EPS_M, distance, type Vec2 } from '../../src/geo/vec';
import { computeBuildable } from '../../src/layout/buildable';
import { aisleRects } from '../../src/layout/metrics';
import {
  frameIsland,
  layoutRow,
  packIsland,
  redirectFrame,
  rowStalls,
  type PackedStall,
} from '../../src/layout/packer';
import type { AisleDir } from '../../src/layout/modules';
import { layoutPivot, placeCandidate } from '../../src/layout/pipeline';
import { buildingArb, exclusionsArb, setbackArb, siteRing } from './generators';
import { checkProperty } from './run';

const std = resolveStandards();

const paramsArb: fc.Arbitrary<CandidateParams> = fc.record({
  axisDeg: fc.integer({ min: 0, max: 1799 }).map((v) => v / 10),
  offsetM: fc.integer({ min: 0, max: 160 }).map((v) => v / 10),
  stallAngleDeg: fc.constantFrom(90 as const, 60 as const, 45 as const),
  crossAisleMode: fc.constantFrom('none' as const, 'oneEnd' as const, 'both' as const),
});

const entranceArb = fc.record({
  edge: fc.nat(),
  t: fc.integer({ min: 0, max: 100 }).map((v) => v / 100),
});

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function box(r: Ring): Box {
  const xs = r.map((v) => v.x);
  const ys = r.map((v) => v.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const boxesMeet = (a: Box, b: Box): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** 点 p から線分 ab への射影の位置（0〜|ab|）と、直線までの距離 */
function project(p: Vec2, a: Vec2, b: Vec2): { s: number; d: number; len: number } {
  const len = distance(a, b);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const s = (p.x - a.x) * ux + (p.y - a.y) * uy;
  const d = Math.abs(-(p.x - a.x) * uy + (p.y - a.y) * ux);
  return { s, d, len };
}

describe('1 つの候補での配置の性質', () => {
  it('どんな敷地・建物・除外エリア・候補でも 1〜5 が成り立つ', async () => {
    await checkProperty(
      fc.property(
        siteRing,
        setbackArb,
        buildingArb,
        exclusionsArb,
        paramsArb,
        entranceArb,
        (outer, setbackM, building, exclusions, params, ent) => {
          const site = { ...createSite(outer, 9), setbackM, roadEdges: [ent.edge % outer.length] };
          const entrances: Entrance[] = [
            { id: 'e1', edgeIndex: ent.edge % outer.length, t: ent.t, widthM: 6, kind: 'both' },
          ];
          const input = { site, building, entrances, exclusions, feeCharged: false };
          const buildable = computeBuildable(input, std);
          const { result, rejected } = placeCandidate(input, params, std, buildable);

          // 5. 最後の確認で落ちる区画がない。島ごとに、動的計画法の台数 ＝ 置いた台数
          expect(rejected).toBe(0);
          const pts = entrances
            .map((e) => entranceGeometry(outer, e)?.center)
            .filter((p): p is Vec2 => p !== undefined);
          let planned = 0;
          buildable.islands.forEach((is, i) => {
            const r = packIsland(is, `i${i}`, params, std, {
              pivot: layoutPivot(site),
              entrancePoints: pts,
            });
            expect(r.stalls.length).toBe(r.plan.stalls);
            planned += r.plan.stalls;
          });
          expect(result.metrics.total).toBe(planned);

          const stalls = result.stalls.map((s) => ({ s, b: box(s.polygon) }));
          // 1. 区画どうしが重ならない
          for (let i = 0; i < stalls.length; i++) {
            for (let j = i + 1; j < stalls.length; j++) {
              const p = stalls[i] as (typeof stalls)[number];
              const q = stalls[j] as (typeof stalls)[number];
              if (!boxesMeet(p.b, q.b)) continue;
              expect(convexRingsOverlap(p.s.polygon, q.s.polygon, EPS_GEOM_M)).toBe(false);
            }
          }
          // 2. 配置可能領域の内側
          for (const { s } of stalls) {
            expect(buildable.islands.some((is) => containsConvexRing(is, s.polygon, EPS_M))).toBe(
              true,
            );
          }
          // 3. 区画と車路が重ならない
          const rects = result.aisles.flatMap((a) => aisleRects(a)).map((r) => ({ r, b: box(r) }));
          for (const { s, b } of stalls) {
            for (const a of rects) {
              if (!boxesMeet(b, a.b)) continue;
              expect(convexRingsOverlap(s.polygon, a.r, EPS_GEOM_M)).toBe(false);
            }
          }
          // 4. 面している主車路の縁に、前辺（どれか 1 辺）が接している
          const byId = new Map(result.aisles.map((a) => [a.id, a]));
          for (const { s } of stalls) {
            const aisle = byId.get(s.aisleId);
            expect(aisle?.kind).toBe('main');
            if (!aisle) continue;
            const [a, b] = aisle.centerline as [Vec2, Vec2];
            const half = aisle.widthM / 2;
            const n = s.polygon.length;
            const touches = s.polygon.some((p, k) => {
              const q = s.polygon[(k + 1) % n] as Vec2;
              const pp = project(p, a, b);
              const pq = project(q, a, b);
              return (
                Math.abs(pp.d - half) < EPS_GEOM_M &&
                Math.abs(pq.d - half) < EPS_GEOM_M &&
                Math.min(pp.s, pq.s) > -EPS_M &&
                Math.max(pp.s, pq.s) < pp.len + EPS_M
              );
            });
            expect(touches).toBe(true);
          }
        },
      ),
      { numRuns: 80 },
    );
  }, 60_000);

  it('一方通行の向きを区間ごとに変えても、重ならず、面している区間の向きへ傾く', async () => {
    await checkProperty(
      fc.property(
        siteRing,
        setbackArb,
        buildingArb,
        exclusionsArb,
        paramsArb.filter((p) => p.stallAngleDeg !== 90),
        fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
        (outer, setbackM, building, exclusions, params, flips) => {
          const site = { ...createSite(outer, 9), setbackM, roadEdges: [0] };
          const input = { site, building, entrances: [], exclusions, feeCharged: false };
          const buildable = computeBuildable(input, std);
          const opts = { pivot: layoutPivot(site), entrancePoints: [] };
          const stalls: { s: PackedStall; b: Box }[] = [];
          const rects: { r: Ring; b: Box }[] = [];
          buildable.islands.forEach((is, i) => {
            const f0 = frameIsland(is, `i${i}`, params, std, opts);
            // 一方通行の車路ごとに、向きをランダムに反転する
            const dirs = new Map<string, AisleDir>();
            f0.aisles.forEach((a, k) => {
              if (a.oneWay && a.direction !== undefined && flips[k % flips.length] === true) {
                dirs.set(a.key, a.direction === 1 ? -1 : 1);
              }
            });
            const f = redirectFrame(f0, dirs);
            const dirOf = new Map(f.aisles.map((a) => [a.key, a.direction ?? 1]));
            const { D, cot } = f.dims;
            for (const row of f.rows) {
              const r = rowStalls(f, layoutRow(f, row));
              expect(r.rejected).toBe(0);
              for (const s of r.stalls) {
                stalls.push({ s, b: box(s.polygon) });
                // 傾き：奥の辺は、面している区間の進行方向へ D·cotθ ずれる
                const local = s.polygon.map(f.toLocal);
                const yF = row.strip.yFront;
                const front = local.filter((v) => Math.abs(v.y - yF) < EPS_GEOM_M);
                const back = local.filter((v) => Math.abs(v.y - yF) >= EPS_GEOM_M);
                const shift =
                  Math.min(...back.map((v) => v.x)) - Math.min(...front.map((v) => v.x));
                expect(Math.abs(shift - (dirOf.get(s.aisleKey) ?? 1) * D * cot)).toBeLessThan(
                  EPS_GEOM_M,
                );
              }
            }
            for (const a of f.aisles) for (const r of aisleRects(a)) rects.push({ r, b: box(r) });
          });
          // 1. 区画どうしが重ならない
          for (let i = 0; i < stalls.length; i++) {
            for (let j = i + 1; j < stalls.length; j++) {
              const p = stalls[i] as (typeof stalls)[number];
              const q = stalls[j] as (typeof stalls)[number];
              if (!boxesMeet(p.b, q.b)) continue;
              expect(convexRingsOverlap(p.s.polygon, q.s.polygon, EPS_GEOM_M)).toBe(false);
            }
          }
          // 2. 配置可能領域の内側、3. 車路と重ならない
          for (const { s, b } of stalls) {
            expect(buildable.islands.some((is) => containsConvexRing(is, s.polygon, EPS_M))).toBe(
              true,
            );
            for (const a of rects) {
              if (!boxesMeet(b, a.b)) continue;
              expect(convexRingsOverlap(s.polygon, a.r, EPS_GEOM_M)).toBe(false);
            }
          }
        },
      ),
      { numRuns: Number(process.env.PROP_RUNS ?? 300) },
    );
  }, 60_000);
});
